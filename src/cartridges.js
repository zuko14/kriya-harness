import { isTest } from "./test-files.js"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import { call, deviceFromEnv } from "./api.js"
import { classify, rankSkills } from "./intent.js"
import { PACKAGE_ROOT } from "./paths.js"

// Harness 2.0 role cartridges (Kriya-Tavi docs/kriya-harness/upgrade_2.0/
// CARTRIDGES.md, W1): one discipline's guidance per builder, mounted first in
// its prompt. Kriya serves them (GET /skills, items with a `cartridge` block,
// only with harness.workforce on); this module picks one for a plan step, by
// code, and fetches its text. Off unless kriya was started with --cartridges
// (KRIYA_CARTRIDGES=on): off, nothing here is called.

/** The role ids Kriya's contract allows (contract/contract.json, copied from Kriya). */
export const ROLES = (() => {
  try {
    return JSON.parse(readFileSync(join(PACKAGE_ROOT, "contract", "contract.json"), "utf8")).cartridgeIds?.roles ?? []
  } catch {
    return []
  }
})()

/** A simple glob (`*`, `**`, literal names) as a regex over a forward-slash path. */
export function globRegex(glob) {
  let out = ""
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === "*" && glob[i + 1] === "*") {
      // `**/` matches zero or more folders; a trailing `**` matches the rest
      if (glob[i + 2] === "/") {
        out += "(?:.*/)?"
        i += 2
      } else {
        out += ".*"
        i += 1
      }
    } else if (c === "*") out += "[^/]*"
    else out += c.replace(/[.+?^${}()|[\]\\]/g, "\\$&")
  }
  return new RegExp(`^${out}$`)
}

/**
 * The cartridge for one plan step, deterministic: the role the plan named (if
 * Kriya serves it), else the role whose globs match most of the step's files
 * (ties: more gates, then the name), else the role pinned to the project
 * (`prefer`, Crew), else the best BM25 match of the step's title and
 * done-when over the roles' descriptions; undefined when nothing fits.
 * @param {{ title: string, doneWhen: string, files: string[], role?: string }} step
 * @param {Array<{ id: string, description: string, cartridge: { role: string, gates: string[], globs: string[] } }>} cartridges
 */
export function selectCartridge(step, cartridges, { prefer, tuned = process.env.KRIYA_MODES3 === "on" } = {}) {
  if (!cartridges.length) return undefined
  if (step.role) {
    const named = cartridges.find((c) => c.cartridge.role === step.role)
    if (named) return named
  }
  const testingStep = step.specTests || /^(?:run (?:full )?verification|(?:(?:write|add|fix|repair|implement|create|extend) (?:the |more )?)?(?:(?:unit|integration|acceptance|property|regression|e2e) )?tests?(?! (?:harness|framework|infrastructure|fixtures?)))\b/i.test(step.title)
  if (testingStep) {
    const qa = cartridges.find(c => c.cartridge.role === "qa")
    if (qa) return qa
  }
  const paths = [...new Set((step.files ?? []).map((f) => f.replace(/\\/g, "/").replace(/^\.\//, "")))]
  // A sibling test may also match a product glob (e.g. api/**). Score the
  // production paths alone when both are present, keeping test-only routing.
  const product = paths.filter(f => !isTest(f) && !/(^|\/)(package\.json|tsconfig(?:\.[^/]+)?\.json|(?:vitest|jest|playwright)\.config\.[^/]+)$/.test(f))
  const files = product.length ? product : paths
  if (files.length) {
    const scored = cartridges
      .map((c) => {
        const res = c.cartridge.globs.map((g) => [g, globRegex(g)])
        const matched = res.filter(([, re]) => files.some((f) => re.test(f)))
        // The most specific glob that matched ("**/models/**/*.sql" over "**/*.sql"), for ties
        return { c, hits: files.filter((f) => res.some(([, re]) => re.test(f))).length, specific: Math.max(0, ...matched.map(([g]) => g.length)) }
      })
      .filter((s) => s.hits > 0)
      .sort((a, b) => b.hits - a.hits || (tuned ? b.specific - a.specific : 0) || b.c.cartridge.gates.length - a.c.cartridge.gates.length || a.c.id.localeCompare(b.c.id))
    if (scored.length) return scored[0].c
  }
  // Crew: the role the person pinned to this project, before guessing from words
  if (prefer) {
    const pinned = cartridges.find((c) => c.cartridge.role === prefer)
    if (pinned) return pinned
  }
  // By words: the title says the discipline; "done when" nearly always says "tests pass", so on its own it
  // never picks a testing role (2026-12-16: a slug helper and an XSS fix both went to qa/sdet)
  const docs = cartridges.map((c) => ({ name: c.id, description: c.description, whenToUse: roleWords(c.cartridge) }))
  const testing = new Set(cartridges.filter((c) => TESTING_ROLES.includes(c.cartridge.role)).map((c) => c.id))
  // Two shared words at least, as for skills: one word alone ("rendering", "helper") picked the wrong role
  // A title in the security vocabulary (xss, csrf, injection, auth…) is a security step
  const security = cartridges.find((c) => c.cartridge.role === "security")
  if (security && classify(step.title, tuned).some((i) => i.id === "security")) return security
  // The words people write for each discipline, in the title: most distinct hits wins, ties in ROLE_WORDS order
  const said = String(step.title ?? "").toLowerCase().replace(/\bwith (?:acceptance|integration|e2e|unit|property|regression) tests?\b/g, " ")
  const hits = Object.entries(tuned ? ROLE_WORDS_3 : ROLE_WORDS)
    .map(([role, words]) => ({ role, n: words.filter((w) => wordRe(w).test(said)).length }))
    .filter((r) => r.n > 0)
    .sort((a, b) => b.n - a.n)
  for (const { role } of hits) {
    const c = cartridges.find((x) => x.cartridge.role === role)
    if (c) return c
  }
  if (product.some(f => /(?:^|\/)src\/.*\.[cm]?ts$/.test(f))) {
    const backend = cartridges.find(c => c.cartridge.role === "backend")
    if (backend) return backend
  }
  const title = String(step.title ?? "").replace(tuned ? GENERIC_3 : GENERIC, " ")
  const [best] = rankSkills(title, docs).filter((r) => r.matched >= 2)
  // The done-when only adds weight to a role the title already shares a word with ("tests pass" alone matched two words of unrelated roles)
  const titled = tuned ? new Set(rankSkills(title, docs).map((r) => r.name)) : undefined
  const done = String(step.doneWhen ?? "").replace(tuned ? GENERIC_3 : GENERIC, " ")
  const [fallback] = best ? [] : rankSkills(`${title} ${tuned ? done.replace(DONE_GENERIC, " ") : done}`, docs).filter((r) => r.matched >= 2 && !testing.has(r.name) && (!titled || titled.has(r.name)))
  const pick = best ?? fallback
  return pick ? cartridges.find((c) => c.id === pick.name) : undefined
}

const TESTING_ROLES = ["qa", "sdet"]

// Each role's everyday words in step titles (whole words, an optional plural). The synced descriptions are
// written for builders, not routing: "Containerise the service with Docker" found no role by them
export const ROLE_WORDS = Object.freeze({
  mobile: ["ios", "android", "swift", "kotlin", "flutter", "react native", "expo", "app store", "play store"],
  graphics: ["shader", "webgl", "three.js", "gltf", "glsl", "particle"],
  game: ["game", "player", "sprite", "enemy", "godot", "unity", "gameplay"],
  ml: ["train", "training", "inference", "embedding", "llm", "classifier", "fine-tune", "fine tune", "rag", "evaluation", "eval", "machine learning", "dataset"],
  database: ["database", "sql", "migration", "schema", "column", "postgres", "mysql", "sqlite", "prisma", "drizzle", "foreign key", "slow query"],
  data: ["etl", "data pipeline", "dbt", "airflow", "warehouse", "ingestion", "ingest", "dag", "analytics"],
  devops: ["docker", "dockerfile", "container", "containerise", "containerize", "ci", "ci pipeline", "deploy pipeline", "build pipeline", "github actions", "kubernetes", "k8s", "helm", "release"],
  cloud: ["terraform", "aws", "gcp", "azure", "s3", "iam", "vpc", "lambda", "pulumi", "cdk", "infrastructure"],
  systems: ["rust", "c++", "kernel", "allocator", "ffi", "embedded", "low-level", "syscall"],
  designer: ["design system", "design token", "theme", "typography", "palette", "brand"],
  frontend: ["page", "screen", "component", "ui", "form", "button", "modal", "navbar", "css", "react", "vue", "svelte"],
  backend: ["api", "endpoint", "route", "handler", "server", "service", "controller", "webhook", "queue", "worker", "graphql", "rest"],
  sdet: ["test harness", "test framework", "fixture", "factory", "flaky"],
  qa: ["test plan", "test case", "acceptance test", "e2e", "end-to-end", "regression suite"],
})
// Harness 3.0 (HX3, PT-CART-01; only with modes3): order breaks ties: the more specific discipline first (infrastructure before data, testing before backend)
export const ROLE_WORDS_3 = Object.freeze({
  security: ["api key", "ssrf", "open redirect", "credential", "argon2", "bcrypt", "signature"],
  mobile: ["ios", "android", "swift", "swiftui", "kotlin", "flutter", "react native", "expo", "app store", "play store"],
  graphics: ["shader", "webgl", "three.js", "gltf", "glsl", "particle"],
  game: ["game", "player", "sprite", "enemy", "enemies", "spawn", "godot", "unity", "gameplay"],
  ml: ["train", "training", "inference", "embedding", "llm", "classifier", "fine-tune", "fine tune", "rag", "evaluation", "eval", "machine learning", "dataset"],
  devops: ["docker", "docker-compose", "dockerfile", "container", "containerise", "containerize", "ci", "ci pipeline", "deploy pipeline", "build pipeline", "github actions", "kubernetes", "k8s", "helm", "release", "deployment"],
  cloud: ["terraform", "aws", "gcp", "azure", "s3", "iam", "vpc", "lambda", "pulumi", "cdk", "infrastructure"],
  database: ["database", "sql", "migration", "schema", "column", "postgres", "mysql", "sqlite", "prisma", "drizzle", "foreign key", "slow query"],
  data: ["etl", "data pipeline", "dbt", "airflow", "warehouse", "ingestion", "ingest", "dag", "analytics"],
  systems: ["rust", "c++", "kernel", "allocator", "ffi", "embedded", "low-level", "syscall"],
  sdet: ["test harness", "test framework", "fixture", "factory", "flaky"],
  qa: ["test plan", "test case", "acceptance test", "e2e", "end-to-end", "regression suite"],
  designer: ["design system", "design token", "theme", "typography", "palette", "brand"],
  frontend: ["page", "screen", "component", "ui", "form", "button", "modal", "navbar", "css", "react", "vue", "svelte"],
  backend: ["api", "endpoint", "route", "handler", "server", "service", "controller", "webhook", "queue", "worker", "graphql", "rest"],
})
const wordRe = (w) => new RegExp(`(?<![\\w.+-])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}s?(?![\\w+-])`, "i")
// Verbs every step has: they say nothing about the discipline ("fix" matched game's "fixed-timestep")
const GENERIC = /\b(fix\w*|add\w*|make|mak\w+|updat\w*|build\w*|creat\w*|implement\w*|writ\w*|chang\w*|new|support\w*|handl\w*|improv\w*)\b/gi
// With modes3: the refactoring verbs too
const GENERIC_3 = /\b(fix\w*|add\w*|make|mak\w+|updat\w*|build\w*|creat\w*|implement\w*|writ\w*|chang\w*|new|support\w*|handl\w*|improv\w*|delet\w*|remov\w*|renam\w*|extract\w*|split\w*|clean\w*|mov\w*|convert\w*|replac\w*|rewrit\w*|old|dead|small|long)\b/gi
// What nearly every step's done-when says: no evidence of a discipline
const DONE_GENERIC = /\b(tests?|pass\w*|green|succeed\w*|check\w*|runs?|work\w*|exit\w*|zero|0)\b/gi

/** A role's own vocabulary, from its synced contract: what it owns and reads, its detectors (SEC-XSS) and review questions */
const roleWords = (c) =>
  [...(c?.owns ?? []), ...(c?.reads ?? []), ...(c?.detectors ?? []).map((d) => d?.id), ...(c?.judgement ?? []).map((j) => j?.ask)]
    .filter((x) => typeof x === "string")
    .join(" ")
    .replace(/[_-]/g, " ")

/** The first lines of a builder's prompt with a cartridge: stable text only, so the cached prefix holds across builders of one role. */
// The protocol every role shares, once in the harness instead of in all sixteen
// cartridges, so their budget goes to their own domain. Only with a cartridge:
// without one the builder's prompt is unchanged (WT-REG-*).
export const ROOT_CAUSE = Object.freeze([
  "## Root cause first (every step)",
  "",
  "1. Reproduce before changing anything: run the failing check or write the smallest failing test, and read the real error.",
  "2. Map before editing shared code: outline the file and list who imports it (code_outline and code_impact when offered). Check every caller of a changed function, type, schema or contract.",
  "3. Fix the cause once, where it lives. Never special-case the test's input or add a fallback that hides the failure.",
  "4. Prove it: the failing case passes, at least one edge or error input is tested, and existing tests pass unchanged.",
  "5. Never swallow an error, skip or weaken a test, loosen a type, silence a compiler or linter, or leave a mock, stub or hard-coded result on a production path. If the step can't be done without one, stop and say why.",
  "6. Some failures aren't yours to code around. Both answers on the same files: flaky, so say so and leave working code alone. A committed test that expects the old behaviour: name the file and the reason; the person approves that change. A command refused as the person's: put it in your summary, and don't try it another way.",
  "7. Read lean: search first, then the lines you need, never a whole large file or log. Look for a helper that already does it before writing one, and keep names you were given exactly.",
])

export function cartridgeSection(name, body) {
  // A 1.1.x cartridge a Kriya server may still serve carries the protocol itself; don't send it twice
  const own = body.includes(ROOT_CAUSE[0]) ? [] : [...ROOT_CAUSE, ""]
  return [`Your role for this step: ${name}. Work as the best engineer in this discipline would, following this guidance.`, "", body.trim(), "", ...own, "---", ""]
}

/**
 * KriyaBench's candidate arm (Kriya-Tavi upgrade_2.0/SELF_EVOLUTION.md §3,
 * OR-20): with KRIYA_BENCH=on, which only the bench runner sets, the
 * candidate file's body replaces one cartridge's text. Without it the file
 * is never read. A file whose body doesn't match its sha256 is refused.
 */
export function benchCandidate(env = process.env) {
  if (env.KRIYA_BENCH !== "on" || !env.KRIYA_CARTRIDGE_FILE) return undefined
  const file = JSON.parse(readFileSync(env.KRIYA_CARTRIDGE_FILE, "utf8"))
  if (file?.kind !== "kriya-cartridge-candidate" || typeof file.body !== "string" || typeof file.cartridgeId !== "string")
    throw new Error("KRIYA_CARTRIDGE_FILE isn't a cartridge candidate.")
  if (createHash("sha256").update(file.body).digest("hex") !== file.sha256) throw new Error("The cartridge candidate doesn't match its sha256.")
  return { cartridgeId: file.cartridgeId, body: file.body.slice(0, 6000) }
}

/**
 * The cartridges shipped in this package (cartridges/index.json, copied from
 * Kriya by scripts/sync-cartridges.js): what builders get when Kriya serves
 * none (signed out, unreachable, Standalone Mode, or no harness.workforce).
 * A body that doesn't match its sha256 drops that cartridge. Read once.
 */
export const bundledCartridges = (() => {
  let items
  return () => {
    if (items) return items
    try {
      const file = JSON.parse(readFileSync(join(PACKAGE_ROOT, "cartridges", "index.json"), "utf8"))
      items = (file?.kind === "kriya-cartridges" ? file.items : [])
        .filter((c) => ROLES.includes(c?.cartridge?.role) && typeof c.body === "string" && createHash("sha256").update(c.body).digest("hex") === c.sha256)
        .map((c) => Object.freeze({ id: c.id, name: c.name, description: c.description, version: c.version, cartridge: c.cartridge, bundled: true, body: c.body.slice(0, 6000) }))
    } catch {
      items = []
    }
    return items
  }
})()

/**
 * Kriya's served cartridges and their texts, fetched once per process
 * (a session's builders share them). Signed out, unreachable or serving none:
 * the cartridges shipped in this package (Crew, owner decision 2026-12-02;
 * before, builders then got no role at all).
 */
export function cartridgeSource({ device = deviceFromEnv, request = call, env = process.env, bundled = bundledCartridges } = {}) {
  let listed // the answer's promise, so two callers at once share one request
  const bodies = new Map()
  const candidate = benchCandidate(env)
  const load = async () => {
    try {
      const d = device()
      const { skills } = d ? await request(d.url, "GET", "/skills", { token: d.token }) : {}
      const served = (skills ?? []).filter((s) => typeof s?.id === "string" && ROLES.includes(s.cartridge?.role) && Array.isArray(s.cartridge.globs) && Array.isArray(s.cartridge.gates))
      if (served.length) return served
    } catch {
      // Unreachable: the shipped ones
    }
    return bundled()
  }
  return {
    // One source for the whole process, so a session's builders never mix the two
    list: () => (listed ??= load()),
    async body(c) {
      if (candidate && c.id === candidate.cartridgeId) return candidate.body
      if (c.bundled) return c.body
      const key = `${c.id}@${c.version}`
      if (bodies.has(key)) return bodies.get(key)
      // The shipped copy of the same id and version, when Kriya can't send it
      const shipped = () => bundled().find((b) => b.id === c.id && b.version === c.version)?.body
      const d = device()
      if (!d) return shipped()
      try {
        const response = await request(d.url, "GET", `/skills/${c.id}/${c.version}`, { token: d.token, raw: true })
        if (!response.ok) return shipped()
        const text = (await response.text()).slice(0, 6000)
        if (!text.trim()) return shipped()
        bodies.set(key, text)
        return text
      } catch {
        return shipped()
      }
    },
  }
}
