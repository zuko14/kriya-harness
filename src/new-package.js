import { existsSync, readdirSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

import { topAgent } from "./auto-safety.js"
import { visible } from "./expectations.js"
import { DECLINED } from "./outward.js"
import { usableLicence } from "./release.js"
import { projectRoot } from "./skill-switches.js"
import { installer, pythonCameAlong, pythonSnapshot } from "./transitive.js"

// The new-package check (Harness 4.0 H4-08, part of toolchain): a model types a package's name from memory, and a name
// that is a little wrong, or was registered last week for exactly that mistake, runs code here. Before the agent's shell
// adds a package, what the registry says about it is looked at: is there one, since when, does it run code when it is
// installed, what licence. Something unusual goes to the person with the facts; nothing unusual passes without a word.
//
// Only the package's name is sent, to the registry the install itself would ask, and no login with it. What comes in with
// it (F4-07, src/transitive.js) is resolved by npm or pnpm themselves, with their own login and every script off; in
// Full access that is a note on the result, never a question. Python's lockfiles are compared after the install.
// shortcut: npm (also pnpm, yarn, bun) and PyPI, read from the command as written; a script that installs isn't seen,
// and what yarn, bun or pip bring along isn't either. A range is looked at by its latest version.

const MONTH_MS = 30 * 86_400_000
const LOOK_MS = 6000
const MAX_PACKAGES = 20

// Names people mean when they are a letter off; each is also never taken for a slip of another one
const KNOWN = {
  npm: "react react-dom preact next vue svelte express fastify koa hono axios lodash underscore moment dayjs date-fns typescript tsx vite vitest @types/node @types/react webpack rollup esbuild eslint prettier jest mocha chai playwright @playwright/test puppeteer cypress tailwindcss postcss sass zod yup joi prisma mongoose mongodb mysql mysql2 redis ioredis sequelize drizzle-orm knex stripe openai dotenv commander chalk inquirer uuid nanoid jsonwebtoken bcrypt bcryptjs passport cors helmet multer nodemailer socket.io aws-sdk @aws-sdk/client-s3 @supabase/supabase-js graphql three react-router react-router-dom react-query redux zustand sharp cheerio left-pad".split(" "),
  pypi: "requests numpy pandas scipy matplotlib seaborn scikit-learn torch tensorflow keras transformers flask django fastapi uvicorn gunicorn pydantic sqlalchemy alembic psycopg2 psycopg2-binary pymongo redis celery boto3 openai anthropic langchain pytest black ruff mypy pillow beautifulsoup4 lxml selenium playwright httpx aiohttp click typer rich pyyaml python-dotenv cryptography jinja2 opencv-python".split(" "),
}

/* ───────────────────────────── the command ───────────────────────────── */

const RUNNERS = /^(?:npm|pnpm|yarn|bun|npx|bunx|pip3?(?:\.\d+)?|python3?(?:\.\d+)?|py|uv|uvx|pipx|poetry|pipenv)$/
// Flags that take the next word with them
const WITH_VALUE = /^--(?:workspace|prefix|registry|filter|tag|cache|userconfig|dir|cwd|group|extra|index-url|extra-index-url|index|find-links|target|python|requirement|constraint|editable|with|from|package|call|loglevel|platform)$/
// The short ones mean something else to each tool: npm's -f forces, pip's names an address
const SHORT = { npm: "wC", npx: "pcw", pnpm: "CF", pip: "rceitf", uv: "rpP", uvx: "p", poetry: "GCP" }
const FROM = /^(?:--registry|--index-url|--extra-index-url|--index|-i|--find-links)$/

/** The simple commands of a line, each as words; quotes and comments as a shell reads them */
function commandsIn(line) {
  const text = String(line ?? "").replace(/<<-?\s*(["']?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\s|$)/g, " ").replace(/[\\`]\r?\n/g, " ")
  const all = [[]]
  let word
  for (const [, double, single, end, space, plain] of text.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'|(&&|\|\||[;|&\n()]|(?<=^|\s)#[^\n]*)|([^\S\n]+)|([^\s"';|&()]+)/g)) {
    if (end !== undefined || space !== undefined) {
      if (word !== undefined) all.at(-1).push(word)
      word = undefined
      if (end !== undefined) all.push([])
    } else word = (word ?? "") + (double ?? single ?? plain)
  }
  if (word !== undefined) all.at(-1).push(word)
  return all
}

const npmSpec = (spec) => {
  const real = /^(?:@[^/]+\/)?[^@/]+@npm:(.+)$/.exec(spec)?.[1] ?? spec
  const m = /^((?:@[a-z\d~][\w.~-]*\/)?[a-z\d~][\w.~-]*)(?:@(.+))?$/i.exec(real)
  if (m && !/^(?:git|https?|github|file|link|workspace):/i.test(m[2] ?? "")) return { from: "npm", name: m[1], ...(m[2] && { version: m[2] }) }
  return /^(?:\.{0,2}[\\/]|[a-z]:[\\/]|~|file:|link:|workspace:|\.$)|\.tgz$/i.test(real) && !/^https?:/i.test(real) ? undefined : { from: "npm", name: real, address: true }
}
const pySpec = (spec) => {
  const m = /^([a-z\d][\w.-]*)(?:\[[^\]]*\])?\s*(?:(?:===?|@)\s*([\w.!+-]+)|[<>=~!].*)?$/i.exec(spec)
  if (m && !/\.(?:whl|zip|tar\.gz)$/.test(spec)) return { from: "pypi", name: m[1].toLowerCase().replace(/[-_.]+/g, "-"), ...(m[2] && { version: m[2] }) }
  return /^(?:git|hg|https?)|\s@\s|@\s*(?:git|https?)/.test(spec) ? { from: "pypi", name: spec, address: true } : undefined
}

/**
 * The packages a shell command adds, one per name in it.
 * @returns {{ from: "npm" | "pypi", name: string, version?: string, address?: boolean, program?: string, noScripts?: boolean, elsewhere?: string }[]}
 */
export function addedPackages(command) {
  const found = []
  for (const words of commandsIn(command)) {
    const at = words.findIndex((w) => !/^\w+=/.test(w) && !/^(?:sudo|time|env|command|exec|then|do|else|!|corepack)$/.test(w))
    let [tool, ...rest] = at < 0 ? [] : words.slice(at)
    tool = tool?.split(/[\\/]/).at(-1).replace(/\.(?:exe|cmd|ps1)$/i, "")
    if (!tool || !RUNNERS.test(tool)) continue
    if (/^(?:python.*|py)$/.test(tool)) {
      if (rest[0] !== "-m" || rest[1] !== "pip") continue
      tool = "pip"
      rest = rest.slice(2)
    }
    const flags = []
    const plain = []
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === "--") break
      if (!rest[i].startsWith("-")) plain.push(rest[i])
      else if (rest[i].includes("=") || !(WITH_VALUE.test(rest[i]) || (/^-\w$/.test(rest[i]) && SHORT[tool.replace(/^pip.*/, "pip")]?.includes(rest[i][1])))) flags.push(rest[i].split(/=(.*)/s).slice(0, 2))
      else flags.push([rest[i], rest[++i]])
    }
    const valueOf = (...names) => flags.find(([f]) => names.includes(f))?.[1]
    const elsewhere = flags.find(([f, v]) => FROM.test(f) && v)?.[1]
    const more = { ...(flags.some(([f]) => f === "--ignore-scripts") && { noScripts: true }), ...(elsewhere && { elsewhere }) }
    const add = (specs, read, extra) => found.push(...specs.map(read).filter(Boolean).map((p) => ({ ...p, ...more, ...extra })))
    const [verb, ...names] = plain
    if (/^(?:npx|bunx)$/.test(tool) || (/^(?:pnpm|yarn)$/.test(tool) && verb === "dlx") || (tool === "npm" && /^(?:exec|x)$/.test(verb)) || (tool === "bun" && verb === "x")) {
      const program = /^(?:npx|bunx)$/.test(tool) ? verb : names[0]
      const named = valueOf("-p", "--package")
      if (named) add([named], npmSpec)
      else if (program) add([program], npmSpec, { program: program.replace(/(?<=.)@.*$/, "") })
    } else if (/^(?:npm|pnpm|yarn|bun)$/.test(tool)) {
      if (/^(?:create|init|innit)$/.test(verb) && names[0] && !/^\./.test(names[0])) {
        const m = /^(@[^/@]+)?\/?([^@]*)(@.+)?$/.exec(names[0])
        add([`${m[1] ? `${m[1]}/` : ""}create${m[2] ? `-${m[2]}` : ""}${m[3] ?? ""}`], npmSpec)
      } else if (/^(?:add|install|i|in|ins|inst|isntall)$/.test(verb)) add(names, npmSpec)
      else if (tool === "yarn" && verb === "global" && names[0] === "add") add(names.slice(1), npmSpec)
    } else if (/^pip/.test(tool) && verb === "install") add(names, pySpec)
    else if (tool === "uv" && verb === "add") add(names, pySpec)
    else if (tool === "uv" && verb === "pip" && names[0] === "install") add(names.slice(1), pySpec)
    else if (tool === "uv" && verb === "tool" && /^(?:install|run)$/.test(names[0])) add(names.slice(1, 2), pySpec)
    else if (tool === "uvx" && verb) add([valueOf("--from") ?? verb], pySpec)
    else if (/^(?:pipx|pipenv)$/.test(tool) && /^(?:install|run)$/.test(verb) && !(tool === "pipenv" && verb === "run")) add(names.slice(0, tool === "pipx" ? 1 : undefined), pySpec)
    else if (tool === "poetry" && verb === "add") add(names, pySpec)
  }
  return found
}

/* ───────────────────────────── the project ───────────────────────────── */

const readText = (file) => {
  try {
    return readFileSync(file, "utf8")
  } catch {
    return ""
  }
}
const readJson = (file) => {
  try {
    return JSON.parse(readText(file))
  } catch {
    return {}
  }
}
const escaped = (name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** The names this folder's project declares */
function declared(folders, from) {
  if (from !== "npm") return []
  return folders.flatMap((dir) => Object.entries(readJson(join(dir, "package.json"))).flatMap(([key, value]) => (/ependencies$/.test(key) && value && typeof value === "object" ? Object.keys(value) : [])))
}

/** Whether the project already has the package, at that version when one is named: then nothing new comes in */
function has(folders, p) {
  if (p.address) return false
  if (p.program && folders.some((dir) => ["", ".cmd"].some((ext) => existsSync(join(dir, "node_modules", ".bin", p.program + ext))))) return true
  const exact = p.version && !/^[\^~<>=*]|^latest$|\s/.test(p.version) ? p.version : undefined
  return folders.some((dir) => {
    if (p.from === "npm") {
      const versions = Object.entries(readJson(join(dir, "package-lock.json")).packages ?? {}).filter(([path]) => path.endsWith(`node_modules/${p.name}`)).map(([, v]) => v.version)
      if (exact && versions.length) return versions.includes(exact)
      if (versions.length || (!exact && declared([dir], "npm").includes(p.name))) return true
      return ["pnpm-lock.yaml", "yarn.lock", "bun.lock"].some((f) => new RegExp(`(?:^|[\\s"'/])${escaped(p.name)}@(?:npm:)?${exact ? `(?:[^\\n]*\\n\\s+version:? "?)?${escaped(exact)}(?![\\w.])` : ""}`, "m").test(readText(join(dir, f))))
    }
    const name = escaped(p.name).replace(/-/g, "[-_.]")
    let files = []
    try {
      files = readdirSync(dir).filter((f) => /^(?:requirements[\w.-]*\.txt|pyproject\.toml|poetry\.lock|uv\.lock|Pipfile(?:\.lock)?)$/.test(f))
    } catch {
      // No such folder
    }
    return files.some((f) => new RegExp(`(?:^|["'\\s])${name}(?:\\[[^\\]]*\\])?(?:["'\\s;<>=~!]${exact ? `[^\\n]*(?:\\n[^\\n]*)?${escaped(exact)}(?![\\w.])` : ""}|$)`, "im").test(readText(join(dir, f))))
  })
}

/* ───────────────────────────── the registry ───────────────────────────── */

/** npm's own setting for where this name comes from: only the address is read, never a login beside it */
function npmRegistry(name, root, env) {
  const scope = /^(@[^/]+)\//.exec(name)?.[1]
  const files = [join(root, ".npmrc"), join(homedir(), ".npmrc")].map(readText)
  const setting = (key) => files.map((t) => new RegExp(`^\\s*${escaped(key)}\\s*=\\s*["']?(https?://[^\\s"']+)`, "m").exec(t)?.[1]).find(Boolean)
  const url = (scope && setting(`${scope}:registry`)) ?? env.npm_config_registry ?? env.NPM_CONFIG_REGISTRY ?? setting("registry") ?? "https://registry.npmjs.org"
  return url.replace(/\/+$/, "")
}

/**
 * What the registry says: { exists, first, scripts, licence }, or { problem } when it said nothing usable.
 * @param {{ from: string, name: string, version?: string }} p
 */
export async function lookUp(p, root, { registries = {}, env = process.env, timeoutMs = LOOK_MS, fetchImpl = fetch } = {}) {
  const base = registries[p.from] ?? (p.from === "npm" ? npmRegistry(p.name, root, env) : "https://pypi.org/pypi")
  const host = new URL(base).host
  const signal = AbortSignal.timeout(timeoutMs)
  const get = async (path) => {
    try {
      const response = await fetchImpl(`${base}/${path}`, { headers: { accept: "application/json" }, credentials: "omit", signal })
      return response.status === 404 ? { missing: true } : response.ok ? { doc: await response.json() } : { problem: `${host} answered ${response.status}` }
    } catch (error) {
      return { problem: error?.name === "TimeoutError" ? `no answer from ${host} in ${Math.ceil(timeoutMs / 1000)} seconds` : `${host} couldn't be reached` }
    }
  }
  if (p.from === "pypi") {
    const { doc, ...none } = await get(`${p.name}/json`)
    if (!doc) return none.missing ? { exists: false } : none
    const times = Object.values(doc.releases ?? {}).flat().map((f) => Date.parse(f.upload_time_iso_8601)).filter(Number.isFinite)
    const { license_expression: expression, license, classifiers = [] } = doc.info ?? {}
    const classed = classifiers.filter((c) => /^License :: /.test(c)).map((c) => c.split(" :: ").at(-1))
    return { exists: true, first: times.length ? Math.min(...times) : undefined, scripts: doc.urls?.length && !doc.urls.some((f) => f.packagetype === "bdist_wheel") ? ["setup"] : [], licence: expression || (license && license.length < 80 ? license : undefined) || classed.join(" OR ") || undefined }
  }
  // One version's record is small; the whole package's, with its age, can be 30 MB, and isn't needed for a name everybody knows
  const name = p.name.replace("/", "%2f")
  const wanted = p.version && !/[\s^~<>=*|]/.test(p.version) ? encodeURIComponent(p.version) : "latest"
  const [one, whole] = await Promise.all([get(`${name}/${wanted}`), KNOWN.npm.includes(p.name) ? {} : get(name)])
  const version = one.doc ?? whole.doc?.versions?.[whole.doc["dist-tags"]?.latest]
  if (!version) return one.missing || whole.missing ? { exists: false } : one
  return { exists: true, first: Date.parse(whole.doc?.time?.created) || undefined, ...(whole.problem && { unread: whole.problem }), scripts: ["preinstall", "install", "postinstall"].filter((s) => version.scripts?.[s]), licence: (typeof version.license === "string" ? version.license : version.license?.type) || undefined }
}

/** Whether one slip of the fingers makes one name of the other: a letter more, less, other, or two swapped */
function near(a, b) {
  if (a === b || Math.abs(a.length - b.length) > 1 || Math.min(a.length, b.length) < 4) return false
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  const [x, y] = [a.slice(i), b.slice(i)]
  return x.slice(1) === y || x === y.slice(1) || x.slice(1) === y.slice(1) || (x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2))
}

const ago = (ms) => {
  const days = Math.floor(ms / 86_400_000)
  return days < 1 ? "today" : `${days} day${days === 1 ? "" : "s"} ago`
}

const PY_FINE = /^(?:.*\b(?:MIT|BSD|Apache|ISC|Mozilla Public License 2|MPL[- ]?2|Python Software Foundation|PSF|Unlicense|Public Domain)\b.*)$/i

/** What is out of the ordinary about a package, each in words; none: it passes without a question */
export function unusual(p, facts, { now = Date.now(), known = [] } = {}) {
  const names = [...new Set([...known, ...KNOWN[p.from]])]
  const meant = names.includes(p.name) ? undefined : names.find((n) => near(n, p.name))
  if (p.address) return ["it comes straight from an address, which no registry can say anything about"]
  const out = []
  if (p.elsewhere) out.push(`the command takes it from another registry (${p.elsewhere})`)
  const famous = KNOWN[p.from].includes(p.name)
  // Slow to answer about a package everybody has isn't a reason to ask
  if (facts.problem && famous) return out
  if (facts.problem) return [...out, `it couldn't be looked up: ${facts.problem}`]
  if (!facts.exists) return [...out, `it isn't in the registry${p.version && facts.exists === false ? " (or not at that version)" : ""}${meant ? `; ${meant} is` : ""}`]
  if (meant) out.push(`its name is one letter from ${meant}`)
  if (famous) {
    // Its age says nothing
  } else if (!facts.first) out.push(`since when it exists isn't known${facts.unread ? `: ${facts.unread}` : ""}`)
  else if (now - facts.first < MONTH_MS) out.push(`it was first published ${ago(now - facts.first)}`)
  if (facts.scripts.length && !p.noScripts) out.push(p.from === "pypi" ? "it is built on this computer, which runs its own code" : `it runs code of its own when it's installed (${facts.scripts.join(", ")})`)
  if (!facts.licence) out.push("it states no licence")
  else if (!(p.from === "pypi" ? PY_FINE.test(facts.licence) : usableLicence(facts.licence))) out.push(`its licence is ${facts.licence.slice(0, 80)}, which isn't one of the usual open ones`)
  return out
}

/* ───────────────────────────── the hook ───────────────────────────── */

/**
 * The tools/pre-execute hook. Where the person isn't asked (Auto, Read only) or can't be (a helper), something unusual
 * is refused with the facts; Full access is the person's choice to not be protected here.
 * The returned hook's `results` (tools/post-execute) puts what is only worth a note under the command's result.
 * @param {{ approval: () => any, agents: () => any, preset: (agent: any) => string | undefined, cwdOf: (agent: any) => string | undefined, look?: typeof lookUp, came?: typeof import("./transitive.js").cameAlong, now?: () => number, env?: NodeJS.ProcessEnv }} host
 *   came: what comes in with the packages (F4-07); left out, that isn't looked at and Full access not at all
 */
export function packageGuard({ approval, agents, preset, cwdOf, look = lookUp, came, now = Date.now, env = process.env }) {
  const agreed = new Map()
  const notes = new Map()
  const guard = async (exec, next) => {
    const command = exec.arguments?.command ?? exec.arguments?.text
    // With the agent's shell offline an install reaches nothing, and neither does this
    if (!/^(?:bash|pwsh|terminal_send)$/.test(exec.name) || !exec.agent || typeof command !== "string" || env.KRIYA_SHELL_OFFLINE === "on") return next()
    const packages = addedPackages(command)
    if (!packages.length) return next()
    const lead = topAgent(exec.agent, agents())
    const free = lead !== undefined && preset(lead) === "full-access"
    if (free && !came) return next()
    const cwd = cwdOf(exec.agent) ?? process.cwd()
    const folders = [...new Set([typeof exec.arguments.workdir === "string" ? exec.arguments.workdir : cwd, cwd, projectRoot(cwd)])]
    const session = String((lead ?? exec.agent).session?.id)
    const known = agreed.get(session) ?? agreed.set(session, new Set()).get(session)
    const key = (p) => `${p.from} ${p.name} ${p.version ?? ""} ${p.elsewhere ?? ""}`
    const fresh = [...new Map(packages.map((p) => [key(p), p])).values()].filter((p) => !known.has(key(p)) && !has(folders, p))
    if (!fresh.length) return next()
    const looked = await Promise.all(fresh.slice(0, MAX_PACKAGES).map(async (p) => {
      const facts = p.address ? {} : await look(p, projectRoot(cwd))
      return { p, facts, why: unusual(p, facts, { now: now(), known: declared(folders, p.from) }) }
    }))
    // A name the registry doesn't have isn't asked about a second time
    const along = came && (await broughtAlong(command, looked.filter((l) => l.facts.exists !== false).map((l) => l.p), typeof exec.arguments.workdir === "string" ? exec.arguments.workdir : cwd, projectRoot(cwd)))
    const odd = looked.filter((l) => l.why.length)
    const more = fresh.length - looked.length
    if (along?.why) notes.set(exec.callId, { text: `Kriya didn't look at what comes with ${fresh.length === 1 ? "it" : "them"}: ${along.why}.` })
    if (along?.scripts?.length && !fresh.every((p) => p.noScripts)) odd.push({ p: { name: `what comes with ${fresh.length === 1 ? fresh[0].name : "them"}` }, why: [`${along.added} ${along.baseline ? "new " : ""}package${along.added === 1 ? "" : "s"}${along.baseline ? "" : " (no lockfile, so all are counted)"}, of which these run code on install: ${along.scripts.slice(0, 8).join(", ")}${along.scripts.length > 8 ? ` and ${along.scripts.length - 8} more` : ""}${along.unseen ? `; ${along.unseen} couldn't be asked about` : ""}`] })
    else if (along?.unseen) notes.set(exec.callId, { text: `Kriya couldn't ask about ${along.unseen} of the ${along.added} packages that come with ${fresh.length === 1 ? "it" : "them"}.` })
    // Python's tools say what came only once they have run
    const after = came && fresh.some((p) => p.from === "pypi") ? { before: pythonSnapshot(folders), names: fresh.map((p) => p.name) } : undefined
    if (after) notes.set(exec.callId, after)
    const goOn = async () => {
      const decision = await next()
      if (decision?.kind === "deny") notes.delete(exec.callId)
      return decision
    }
    if (free) {
      if (odd.length || more) notes.set(exec.callId, { ...notes.get(exec.callId), text: `Full access, so nothing was asked. What is unusual about what this adds:\n${visible(odd.map(({ p, why }) => `- ${p.name}: ${why.join("; ")}`).join("\n"))}${more ? `\n- ${more} more not looked at` : ""}` })
      return goOn()
    }
    if (!odd.length && !more) return goOn()
    const facts = visible([...odd.map(({ p, why }) => `- ${p.name}${p.version ? `@${p.version}` : ""}: ${why.join("; ")}`), ...(more ? [`- ${more} more package${more === 1 ? " was" : "s were"} not looked at: at most ${MAX_PACKAGES} at a time`] : [])].join("\n"))
    const ask = approval()
    if (lead === exec.agent && ask?.effectivePolicy(lead.session) === "ask") {
      const answer = await ask.request({ agent: exec.agent, toolName: exec.name, callId: exec.callId, reason: `Add ${odd.length + more === 1 ? "a new package" : "new packages"} to this project? What is unusual:\n${facts}\n\n${visible(command)}`, signal: exec.signal })
      if (answer !== "allowed-once") return notes.delete(exec.callId), { kind: "deny", reason: `${DECLINED}\n${facts}` }
      for (const p of fresh) known.add(key(p))
      return goOn()
    }
    notes.delete(exec.callId)
    const scripts = odd.length && !more && odd.every((o) => o.why.length === 1 && /runs code of its own|run code on install/.test(o.why[0]))
    return { kind: "deny", reason: `Kriya looked at what this would add, and stopped it:\n${facts}\nCheck the name first. The person wasn't asked here; if it is the right package, tell them what it is for and that they can install it themselves.${scripts ? " With --ignore-scripts it installs without running that code, though it may then not work." : ""}` }
  }
  /** The npm or pnpm dry run for the names in this command; undefined for a command that runs a program or isn't theirs */
  async function broughtAlong(command, fresh, workdir, root) {
    const named = fresh.filter((p) => p.from === "npm" && !p.program && !p.address)
    if (!named.length) return undefined
    const how = installer(command, workdir)
    if (!how) return { why: "only npm and pnpm can resolve an install without doing it" }
    const registry = npmRegistry(named[0].name, root, env)
    return came({ ...how, root, specs: named.map((p) => (p.version ? `${p.name}@${p.version}` : p.name)), names: named.map((p) => p.name), registry, elsewhere: named[0].elsewhere, env })
  }
  guard.results = async (exec, result, next) => {
    const decision = await next()
    const note = notes.get(exec.callId)
    if (!note) return decision
    notes.delete(exec.callId)
    if (decision.kind !== "accept" || result.isError || Object.hasOwn(decision, "value")) return decision
    let after = ""
    if (note.before) {
      const found = pythonCameAlong(note.before, note.names)
      after = found.why ? `After the install: what came with it wasn't seen (${found.why}).` : found.added ? `After the install: ${found.added} more package${found.added === 1 ? "" : "s"} came with it${found.builds.length ? `; these have no wheel, so they were built on this computer, which ran their code: ${visible(found.builds.slice(0, 8).join(", "))}` : ""}.` : ""
    }
    const text = [note.text, after].filter(Boolean).join("\n")
    return text ? { ...decision, content: [...(decision.content ?? result.content ?? []), { type: "text", text }] } : decision
  }
  return guard
}
