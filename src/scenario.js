import { worktreeHome } from "./worktree-home.js"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { join } from "node:path"

import { localUrl } from "./browser.js"
import { snapshot } from "./checkpoints.js"
import { copies } from "./copies.js"
import { git as runGit } from "./git.js"
import { kriyaHome, writeAtomic } from "./paths.js"
import { projectRoot } from "./skill-switches.js"
import { hostedDatabase, isLocalDatabase } from "./stack.js"
import { APP_SECONDS, appCommand, DESKTOP, plain, readDraft, served, siteOf, toldBy, useStarter, writeDraft } from "./starter.js"
import { addWorktree, claimRunDir, git, removeWorktrees } from "./swarm.js"
import { confirmedCheck, VerifyError } from "./verify.js"
import { hider } from "./project-secrets.js"
import { checkEnv, copyShell, passedSecrets, recipeFor } from "./ready.js"
import { projectKey } from "./runrecord.js"

// Show me it works (Harness 4.0 H4-18): a few steps in plain words that the person agrees to, replayed by code in a fresh
// browser on the version before a change and on the one after it. Each step either happened or it didn't: what a model
// says about it is never read. Kept by the person, a scenario joins the starter check (src/starter.js).
//
// Only this computer: the project's own pages, or its app started on a free port and stopped again; nothing is started
// while an env file points at a hosted database (WD-22), and no password is typed.
//
// Harness 4.x F4-10: with a confirmed worktree recipe (src/ready.js) and Kriya's own shell, both versions of an app run
// in throwaway copies that the recipe set up, so each has its own packages, data and ports. Without one, the version
// before runs with what is installed now and the same local database, and the answer says so.

export class ScenarioError extends VerifyError {}

const MAX_STEPS = 40
const STEP_MS = 5000
const QUIET_MS = 300 // nothing asked of the server for this long: the page is done with what it was doing
const FORMS = ['open /prices', 'type "Asha" into "Name"', 'pick "Garden" in "Table"', 'tick "Send me news"', 'press "Book"', 'see "Booked for Asha"', 'don\'t see "Error"']

/* ───────────────── the steps ───────────────── */

const Q = (inner = ".+") => `["“'‘](${inner})["”'’]`
const READ = [
  [/^(?:open|go to|visit) ["“'‘]?([^\s"”'’]+)["”'’]?$/i, ([path]) => {
    const wanted = path.startsWith("/") ? path : `/${path.replace(/^\.\//, "")}`
    if (/^[a-z][a-z\d+.-]*:/i.test(path) || /^\/[\\/]/.test(wanted) || new URL(wanted, "http://here").origin !== "http://here") throw new ScenarioError(`"open ${path}": a scenario opens only this project's own pages, as /prices or prices.html.`)
    return { do: "open", path: wanted }
  }],
  [new RegExp(`^(?:type|enter|fill in|fill) ${Q()} (?:into|in) (?:the )?${Q()}(?: (?:box|field))?$`, "i"), ([text, into]) => ({ do: "type", text, into })],
  [new RegExp(`^(?:pick|choose|select) ${Q()} (?:in|from) (?:the )?${Q()}$`, "i"), ([text, into]) => ({ do: "pick", text, into })],
  [new RegExp(`^(?:tick|check) (?:the )?${Q()}$`, "i"), ([what]) => ({ do: "tick", what })],
  [new RegExp(`^(?:press|click|tap)(?: on)? (?:the )?${Q()}(?: button| link)?$`, "i"), ([what]) => ({ do: "press", what })],
  [new RegExp(`^(?:i (?:should )?)?(?:don['’]t|do not|should ?n['’]t|should not) see ${Q()}$`, "i"), ([what]) => ({ do: "not see", what })],
  [new RegExp(`^(?:i (?:should )?)?see ${Q()}$`, "i"), ([what]) => ({ do: "see", what })],
]

/** One step as the person reads it */
export const stepText = (s) => (s.do === "open" ? `open "${s.path}"` : s.do === "type" ? `type "${s.text}" into "${s.into}"` : s.do === "pick" ? `pick "${s.text}" in "${s.into}"` : `${s.do === "not see" ? "don't see" : s.do} "${s.what}"`)

/** Plain words to steps, by code; words it can't read are an error, never a guess */
export function parseSteps(lines) {
  const said = (Array.isArray(lines) ? lines : []).map((l) => String(l).replace(/\s+/g, " ").trim().replace(/(["”'’\w/])\.$/, "$1")).filter(Boolean)
  if (!said.length) throw new ScenarioError(`A scenario needs steps, for example: ${FORMS.join(", ")}.`)
  if (said.length > MAX_STEPS) throw new ScenarioError(`A scenario has at most ${MAX_STEPS} steps; this one has ${said.length}.`)
  const steps = said.map((line) => {
    for (const [form, make] of READ) {
      const m = line.length <= 600 && form.exec(line)
      if (m) return make(m.slice(1))
    }
    throw new ScenarioError(`Kriya can't replay "${line.slice(0, 200)}". The steps it knows: ${FORMS.join(", ")}.`)
  })
  if (!steps.some((s) => s.do === "see" || s.do === "not see")) throw new ScenarioError('A scenario ends in something to see, or nothing decides whether it worked: add see "…" or don\'t see "…".')
  return steps[0].do === "open" ? steps : [{ do: "open", path: "/" }, ...steps]
}

/** @returns {{ name: string, steps: string[], app?: string }} the steps in Kriya's own words, which parse to themselves */
export function scenarioOf({ name, steps, app }) {
  const called = String(name ?? "").replace(/\s+/g, " ").trim()
  if (!called || called.length > 80 || /["\p{Cc}]/u.test(called)) throw new ScenarioError('Give the scenario a short name, for example "Book a table".')
  const start = app?.trim()
  if (app !== undefined && (!start || start.length > 500 || /[\r\n]/.test(start))) throw new ScenarioError("How the app is started is one line of at most 500 characters.")
  return { name: called, steps: parseSteps(steps).map(stepText), ...(start && { app: start }) }
}

/* ───────────────── replaying ───────────────── */

class Stopped extends Error {}
const pause = (ms) => new Promise((done) => setTimeout(done, ms))
const flat = (text) => text.replace(/\s+/g, " ").trim().toLowerCase()

/** The steps on one address. A step that didn't happen ends it, with why in words that are the same every time */
async function walk(browser, origin, steps, waitMs, picture) {
  const { localContext } = await import("./gates/page.js")
  const { context, ready } = await localContext(browser, { viewport: DESKTOP, onlyHere: true })
  let page
  const told = [] // what alert() and confirm() said: a person reads those too
  const open = new Set()
  let last = 0
  const note = (add) => (request) => {
    if (request.resourceType() === "eventsource") return
    if (add) open.add(request)
    else open.delete(request)
    last = Date.now()
  }
  context.on("request", note(true)).on("requestfinished", note(false)).on("requestfailed", note(false))
  context.on("page", (next) => {
    page = next
    next.on("dialog", (dialog) => (told.push(dialog.message()), dialog.accept().catch(() => {})))
  })
  const settled = async () => {
    last = Math.max(last, Date.now())
    for (const until = Date.now() + waitMs; Date.now() < until && (open.size || Date.now() - last < QUIET_MS); ) await pause(50)
  }
  /** `look` until it gives something, or the step's time is up */
  const until = async (look) => {
    for (const end = Date.now() + waitMs; ; await pause(50)) {
      const found = await look().catch(() => undefined) // the page may be between two addresses
      if (found || Date.now() >= end) return found
    }
  }
  const shows = async (what) => flat([await page.evaluate(() => document.body?.innerText ?? ""), ...told].join(" ")).includes(flat(what))
  /** The one visible thing with this name: exactly it, else part of it */
  const named = async (name, kinds, nothing) => {
    let many = 0
    const one = await until(async () => {
      for (const kind of kinds) {
        const found = kind(name).filter({ visible: true })
        many = await found.count()
        if (many) return many === 1 ? found : undefined
      }
      return undefined
    })
    if (!one) throw new Stopped(many ? `${many} things called "${name}"` : `${nothing} called "${name}"`)
    return one
  }
  const either = (make) => [(name) => make(name, true), (name) => make(name, false)]
  const boxes = either((name, exact) => page.getByLabel(name, { exact }).or(page.getByPlaceholder(name, { exact })))
  const roles = (list) => either((name, exact) => list.map((role) => page.getByRole(role, { name, exact })).reduce((a, b) => a.or(b)))
  const act = (doing, words) =>
    doing.catch(() => {
      throw new Stopped(`${words}: it is covered, turned off or gone`)
    })
  // Acting on a thing that is there: a busy computer may need a moment, whatever the wait for things to show is
  const timeout = Math.max(waitMs, STEP_MS)
  const take = async (s) => {
    if (s.do === "open") {
      // An error with nothing in it is a navigation that failed, and only its response says which
      let status
      const answered = (response) => response.request().isNavigationRequest() && response.frame() === page.mainFrame() && (status = response.status())
      page.on("response", answered)
      const opened = await page.goto(origin + s.path, { waitUntil: "load", timeout: Math.max(waitMs, 15_000) }).then(() => true, () => false)
      page.off("response", answered)
      if (status >= 400) throw new Stopped(`the page answered ${status}`)
      if (!opened) throw new Stopped("the page didn't open")
    } else if (s.do === "press") {
      await act((await named(s.what, [...roles(["button", "link", "tab", "menuitem"]), (name) => page.getByText(name, { exact: true })], "nothing to press")).click({ timeout }), "it couldn't be pressed")
    } else if (s.do === "tick") {
      await act((await named(s.what, roles(["checkbox", "radio", "switch"]), "nothing to tick")).check({ timeout }), "it couldn't be ticked")
    } else if (s.do === "type" || s.do === "pick") {
      const box = await named(s.into, boxes, "no box")
      const { list, secret } = await box.evaluate((el) => ({ list: el.tagName === "SELECT" && [...el.options].map((o) => o.label.trim()), secret: el.type === "password" }))
      if (secret) throw new Stopped(`"${s.into}" is a password box, and Kriya types no passwords`)
      if (list && !list.includes(s.text)) throw new Stopped(`"${s.text}" isn't one of the choices in "${s.into}"`)
      await act(list ? box.selectOption({ label: s.text }, { timeout }) : box.fill(s.text, { timeout }), "it couldn't be filled in")
    } else if (s.do === "see") {
      if (!(await until(() => shows(s.what)))) throw new Stopped("it isn't on the page")
    } else {
      await settled()
      if (!(await until(async () => !(await shows(s.what))))) throw new Stopped("it is on the page")
    }
    if (s.do === "open" || s.do === "press") await settled()
  }
  const done = []
  try {
    await ready()
    await context.newPage()
    for (const s of steps) {
      const why = await take(s).then(
        () => undefined,
        (error) => (error instanceof Stopped ? error.message : "the browser couldn't do it"),
      )
      done.push({ text: stepText(s), ok: !why, ...(why && { why }) })
      if (why) break
    }
    if (picture) {
      const shot = await page.screenshot({ animations: "disabled" }).catch(() => undefined)
      if (shot) writeFileSync(picture, shot, { mode: 0o600 })
      else picture = undefined
    }
    return { ok: done.length === steps.length && done.every((s) => s.ok), of: steps.length, steps: done, ...(picture && { picture }) }
  } finally {
    await context.close().catch(() => {})
  }
}

const freePort = () =>
  new Promise((done, fail) => {
    const probe = createServer().on("error", fail)
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address()
      probe.close(() => done(port))
    })
  })

/** The app, started by `run` on a port of Kriya's choice, for as long as `use` runs */
async function started(app, { root, run }, seconds, use) {
  const [port, hold] = [await freePort(), await freePort()]
  let ended
  const running = Promise.resolve(run(appCommand({ start: app, paths: ["/"], port, hold, holdSeconds: seconds }), { workdir: root, timeoutMs: (APP_SECONDS + seconds + 30) * 1000 })).then((r) => (ended = r))
  const ask = (path) => fetch(`http://127.0.0.1:${hold}${path}`, { signal: AbortSignal.timeout(5000) }).then((r) => r.text(), () => undefined)
  let origin
  while (!ended && !origin) if (!(origin = await ask("/"))) await Promise.race([running, pause(100)])
  try {
    if (origin && !localUrl(origin).error) return await use(origin)
  } finally {
    await ask("/stop")
    await running
  }
  return ended.aborted ? { problem: "stopped" } : { problem: `the app didn't start: ${toldBy(ended, root).error ?? "Kriya's browser couldn't reach it"}` }
}

/**
 * The scenario on one folder as it is now. `ok` is what the steps came to; with a `problem` they couldn't be replayed at
 * all, which is neither a yes nor a no.
 * @param {{ steps: string[], app?: string }} scenario
 * @param {{ root: string, run: Function, browser?: Function, waitMs?: number, picture?: string }} host
 * @returns {Promise<{ ok?: boolean, of?: number, steps?: { text: string, ok: boolean, why?: string }[], picture?: string, problem?: string }>}
 */
export async function replay({ steps: said, app }, { root, run, browser, waitMs = STEP_MS, picture }) {
  const steps = parseSteps(said)
  const hosted = app && hostedDatabase(root)
  if (hosted) return { problem: `the app wasn't started: ${hosted.variable} in ${hosted.file} isn't on this computer` }
  const open = browser ?? (await import("./gates/page.js")).withGateBrowser
  const result = await open((_visit, chrome) => {
    const go = (origin) => walk(chrome, origin, steps, waitMs, picture)
    return app ? started(app, { root, run }, Math.ceil((steps.length * 2 * waitMs) / 1000) + 30, go) : served(join(root, siteOf(root) ?? "."), go)
  })
  return result.unavailable ? { problem: `the pages couldn't be opened: ${result.unavailable}` } : result.value
}

/** Where a replay stopped, or undefined when every step happened */
export const stoppedAt = (r) => (r.problem ? r.problem : r.ok ? undefined : `stopped at step ${r.steps.length} of ${r.of}, ${r.steps.at(-1).text}: ${r.steps.at(-1).why}`)

/* ───────────────── before and after ───────────────── */

const folderOf = (root) => {
  const dir = join(kriyaHome(), "scenarios", projectKey(root))
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return dir
}

/** The commit a change is compared with: the last one, or the one before it when nothing has changed since */
async function earlier(root, asked) {
  const commit = (name) => git(root, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${name}^{commit}`]).then((s) => s.trim(), () => undefined)
  if (asked) {
    const found = await commit(asked)
    if (!found) throw new ScenarioError(`There's no version ${asked} in this project's history.`)
    return found
  }
  const changed = await git(root, ["status", "--porcelain"]).then((s) => s.trim() !== "", () => false)
  return commit(changed ? "HEAD" : "HEAD~1")
}

const outcomeOf = (before, after) => {
  if (after.problem) return "couldn't be shown"
  if (before.problem || before.ok === undefined) return after.ok ? "works, nothing to compare with" : "doesn't work yet"
  if (after.ok) return before.ok ? "worked already" : "works now"
  return before.ok ? "worked before, broken now" : "doesn't work yet"
}

const SHARED = "Both versions used the packages installed now and the same local database, so a change to either isn't undone for the earlier one."

/** F4-10: each version in a copy the recipe set up, which goes again; the app runs there, confined to it */
async function inReadyCopies(root, scenario, commit, folder, host) {
  const made = await runGit(["-c", "user.name=Kriya", "-c", "user.email=kriya@localhost", "-c", "commit.gpgsign=false", "commit-tree", await snapshot(root), "-p", "HEAD", "-m", "kriya: scenario"], { cwd: root })
  if (made.code !== 0) throw new ScenarioError("git couldn't make the throwaway copy's commit.")
  const shell = copyShell()
  const trees = copies(root)
  const side = (at, picture) =>
    trees
      .at(at, async (tree, extra) => {
        const all = { ...process.env, ...extra }
        // The recipe's own variables, by name: DSH's shell drops the ones named like a secret
        const vars = checkEnv(all) ?? {}
        const away = Object.entries(vars).find(([, value]) => /^postgres(ql)?:\/\//.test(value) && !isLocalDatabase(value))
        if (away) return { problem: `the app wasn't started: ${away[0]} in the worktree recipe isn't on this computer` }
        const result = await replay(scenario, { ...host, root: tree, picture, run: (command, { workdir, timeoutMs }) => shell(command, { tree: workdir, env: vars, timeoutMs }) })
        // What the app said as it failed may hold a value the recipe passed by name
        return result.problem ? { ...result, problem: hider(passedSecrets(all))(result.problem) } : result
      })
      .catch((error) => ({ problem: `the copy couldn't be set up: ${error.message}` }))
  try {
    const before = await side(commit, join(folder, "before.png"))
    return { before, after: await side(made.stdout.trim(), join(folder, "after.png")) }
  } finally {
    trees.end()
  }
}

/**
 * The same steps on both versions. The earlier one is a git worktree of its own, taken away again; the person's folder
 * is only read.
 * @param {string} cwd
 * @param {{ name: string, steps: string[], app?: string }} scenario
 * @param {{ run: Function, before?: string, browser?: Function, waitMs?: number }} host
 */
export async function beforeAndAfter(cwd, scenario, { before: asked, ...host }) {
  const root = projectRoot(cwd)
  const folder = folderOf(root)
  const commit = await earlier(root, asked)
  const hosted = scenario.app && hostedDatabase(root)
  // Pages served from the folder need neither packages nor data of their own
  const ready = scenario.app && commit && !hosted ? recipeFor(root) : undefined
  let after
  let limit = ready && !ready.recipe ? `${SHARED} ${ready.note ?? "A confirmed .kriya/worktree.json gives each its own (kriya worktree)."}` : undefined
  let before = { problem: "there is no earlier version in git" }
  if (ready?.recipe) {
    ;({ before, after } = await inReadyCopies(root, scenario, commit, folder, host))
    const missing = [!ready.recipe.install && "install step, so both used the packages installed now", !ready.recipe.prepare && "prepare step, so any data is as the copy found it"].filter(Boolean)
    limit = `Each version ran in a copy set up by the worktree recipe${missing.length ? `, which has no ${missing.join(", and no ")}` : ""}. Files git ignores aren't in a copy.`
  } else if (commit && hosted) before = { problem: `the app wasn't started: ${hosted.variable} in ${hosted.file} isn't on this computer` }
  else if (commit) {
    const dir = join(worktreeHome(kriyaHome()), "swarm", projectKey(root), `scenario-${process.pid}-${Date.now().toString(36)}`)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    claimRunDir(dir)
    const tree = join(dir, "before")
    try {
      await addWorktree(root, tree, commit)
      before = await replay(scenario, { ...host, root: tree, picture: join(folder, "before.png") })
    } finally {
      await removeWorktrees(root, [tree], dir)
    }
  }
  after ??= await replay(scenario, { ...host, root, picture: join(folder, "after.png") })
  writeAtomic(join(folder, "scenario.json"), `${JSON.stringify(scenario, null, 2)}\n`)
  return { name: scenario.name, ...(commit && { commit }), before, after, outcome: outcomeOf(before, after), ...(limit && { limit }) }
}

const OUTCOMES = {
  "works now": "It works now, and didn't before.",
  "worked already": "It works, and it worked before this change too, so this doesn't show what the change did.",
  "worked before, broken now": "It worked before this change and doesn't now.",
  "doesn't work yet": "It doesn't work yet.",
  "works, nothing to compare with": "It works now; whether it did before couldn't be shown.",
  "couldn't be shown": "It couldn't be replayed, so nothing is shown either way.",
}

/** Both sides in words, all from what the browser did */
export function comparison({ name, commit, before, after, outcome, limit }) {
  const side = (r) => (r.problem ? `couldn't be shown, ${plain(r.problem, "")}` : r.ok ? `all ${r.of} steps` : stoppedAt(r))
  return [`"${name}": ${OUTCOMES[outcome]}`, `  Before${commit ? ` (${commit.slice(0, 7)})` : ""}: ${before.problem?.startsWith("there is no") ? "no earlier version in git" : side(before)}`, `  After (as it is now): ${side(after)}`, ...(limit ? [`  ${limit}`] : [])].join("\n")
}

/* ───────────────── keeping it ───────────────── */

/** The project's last replayed scenario, or undefined */
export function readScenario(cwd) {
  const file = join(kriyaHome(), "scenarios", projectKey(projectRoot(cwd)), "scenario.json")
  try {
    return existsSync(file) ? scenarioOf(JSON.parse(readFileSync(file, "utf8"))) : undefined
  } catch {
    return undefined
  }
}

/** The person keeps the replayed scenario: it must work twice, then it is one behaviour of the project's starter check */
export async function keepScenario(cwd, name, host) {
  const root = projectRoot(cwd)
  const scenario = readScenario(root)
  if (!scenario || (name && name !== scenario.name)) throw new ScenarioError(`${scenario ? `The last scenario replayed here is "${scenario.name}", not "${name}"` : "No scenario was replayed here yet"}: kriya verify scenario "<name>" "<step>"… replays one.`)
  const check = confirmedCheck(root)
  if (check && !check.starter) throw new ScenarioError(`This project is held to \`${check.command}\`, a check of its own, which a scenario doesn't replace: ask for a test of "${scenario.name}" in it instead.`)
  for (let i = 0; i < 2; i++) {
    const why = stoppedAt(await replay(scenario, { ...host, root }))
    if (why) throw new ScenarioError(`"${scenario.name}" can't be kept as it is now: ${why}.`)
  }
  const behaviour = { kind: "scenario", ...scenario, by: "person" }
  const others = (list) => [...list.filter((b) => b.kind !== "scenario" || b.name !== scenario.name), behaviour]
  // Into the proposal too, or confirming the next one would drop it
  const draft = readDraft(root)
  writeDraft(root, { ...draft, at: draft.at ?? new Date().toISOString(), behaviours: others(draft.behaviours) })
  useStarter(root, others(check?.starter.behaviours ?? []))
  return behaviour
}
