import { createHash } from "node:crypto"
import { promises as dns } from "node:dns"
import { readdirSync } from "node:fs"
import { join } from "node:path"

// Your steps (Harness 4.0 H4-09): what only the person may do (src/release.js PERSONS_ONLY), as steps. Each has why, the
// exact command, what to look at before, and a check after that only reads. The list is the project's, in the order the
// commands came up, and outlives the session (src/release.js keeps it).
//
// - Nothing here runs a step's command. The programs a check starts are the fixed ones in CHECKS below.
// - `verified` is said only by a check that saw it. Without one, or when it can't run, the step reads "you said it's
//   done". A name that was there before the step proves nothing, so it isn't counted.
//
// shortcut: checks for GitHub, git, Supabase, Vercel, Wrangler, Fly and DNS records; anything else is on the person's
// word. Add a row to CHECKS when a host's own read-only command shows it without printing a value.

export const SAID = "you said it's done"
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/
const HOSTNAME = /^(?=.{1,253}$)(?:[a-z0-9_*](?:[a-z0-9_-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}\.?$/i
const REF = /^(?!-)[\w./-]{1,200}$/

/** A command's words, quotes taken off, up to where the shell starts another */
const wordsOf = (command) => [...command.matchAll(/"([^"]*)"|'([^']*)'|(&&|\|\||[;|\n])|([^\s"';|&]+)/g)].reduce((out, m) => (out.done || m[3] ? { ...out, done: true } : { words: [...out.words, m[1] ?? m[2] ?? m[4]] }), { words: [] }).words
/** What follows `a b c` in the command, or undefined */
const after = (command, start) => {
  const at = command.search(start)
  return at < 0 ? undefined : wordsOf(command.slice(at).replace(start, ""))
}
const plain = (words) => words.filter((w) => !w.startsWith("-"))
const valueOf = (words, ...flags) => {
  for (const [i, w] of words.entries()) for (const f of flags) if (w === f) return words[i + 1]
    else if (w.startsWith(`${f}=`)) return w.slice(f.length + 1)
  return undefined
}

/** The migrations this folder has, by version */
function migrations(root) {
  try {
    return readdirSync(join(root, "supabase", "migrations")).map((f) => /^(\d{4,20})_.*\.sql$/.exec(f)?.[1]).filter(Boolean).sort()
  } catch {
    return []
  }
}

// The flags of `gh secret set|delete` (gh 2.103's help): these take a value, the others don't
const GH_SHORT = { a: "app", b: "body", e: "env", f: "env-file", o: "org", r: "repos", R: "repo", v: "visibility", u: "user" }
const GH_VALUED = new Set(["app", "body", "env", "env-file", "org", "repos", "repo", "visibility"])
// Which place `gh secret list` then reads; each of these flags is also one of its own
const GH_WHERE = new Set(["app", "env", "org", "repo", "user"])

/** A `gh secret` command read into verb, name and flags. Its value (a flag, a pipe or a here-string) is never in the result. */
function ghSecret(command) {
  const at = /\bgh\s+secret\b/i.exec(command)
  if (!at) return undefined
  const words = wordsOf(command.slice(at.index + at[0].length))
  const flags = []
  const rest = []
  for (let i = 0; i < words.length; i++) {
    if (/^\d*[<>]/.test(words[i])) break // a redirect or here-string: what follows may be the value
    const long = /^--([a-z-]+)(?:=(.*))?$/.exec(words[i])
    const short = /^-([A-Za-z])=?(.*)$/.exec(words[i])
    const flag = long ? long[1] : short ? (GH_SHORT[short[1]] ?? short[1]) : undefined
    if (flag === undefined) rest.push(words[i])
    else if (GH_VALUED.has(flag)) {
      const value = (long ? long[2] : short[2] || undefined) ?? words[++i]
      if (flag !== "body") flags.push([flag, value ?? ""])
    } else flags.push([flag])
  }
  const [verb, ...named] = rest
  if (!/^(?:set|delete|remove)$/i.test(verb ?? "")) return undefined
  // Exactly one word can be the name; with more, one of them may be part of a value
  const name = named.length === 1 && NAME.test(named[0]) ? named[0] : undefined
  // A `cd` or GH_REPO= at the very start says which repository; anywhere later it could be inside a value
  const lead = /^\s*(?:(?:cd\s+(?:"[^"$`]*"|'[^']*'|[^\s;&|$`]+)\s*&&|GH_(?:REPO|HOST)=[\w./-]+)\s*)*/.exec(command)[0].trim()
  return { verb: verb.toLowerCase(), name, named: named.length, flags, lead }
}

/** That command written again without its value */
function ghText({ verb, name, named, flags, lead }) {
  const file = flags.some(([f]) => f === "env-file")
  const words = flags.map(([f, v]) => `--${f}${v === undefined ? "" : ` ${/^[\w./,-]+$/.test(v) ? v : JSON.stringify(v)}`}`)
  return [lead, "gh secret", verb, name ?? (file && !named ? "" : "<name>"), ...words].filter(Boolean).join(" ")
}

/** Which check a command has: { kind, …what it looks for }, or undefined */
function checkFor(command, root) {
  let words = after(command, /\bgh\s+pr\s+merge\b/i)
  if (words) {
    const repo = valueOf(words, "-R", "--repo")
    const pr = plain(words).find((w) => /^#?\d{1,9}$/.test(w))?.replace("#", "")
    return pr && (!repo || REF.test(repo)) ? { kind: "pr", pr, ...(repo && { repo }) } : undefined
  }
  words = after(command, /\bgit\s+push\b/i)
  if (words) {
    const [remote, spec] = plain(words)
    const [from, to] = (spec ?? "").replace(/^\+/, "").split(":")
    return remote && REF.test(remote) && REF.test(from) && (!to || REF.test(to)) ? { kind: "pushed", remote, from, to: (to ?? from).replace(/^refs\/heads\//, "") } : undefined
  }
  words = after(command, /\bgit\s+merge\b/i)
  if (words) return plain(words).length === 1 && REF.test(plain(words)[0]) ? { kind: "merged", from: plain(words)[0] } : undefined
  if (/\bsupabase\s+(?:db\s+push|migration\s+up)\b/i.test(command) && !/--db-url|--project-ref/.test(command)) {
    const versions = migrations(root)
    return versions.length ? { kind: "migrations", versions } : undefined
  }
  const gh = ghSecret(command)
  if (gh) {
    // Not from a file (the names aren't read), not with --no-store (nothing is stored), and not from another folder or host
    if (!gh.name || gh.lead || gh.flags.some(([f, v]) => f === "env-file" || f === "no-store" || (GH_WHERE.has(f) && v !== undefined && !REF.test(v)))) return undefined
    const where = gh.flags.filter(([f]) => GH_WHERE.has(f)).flatMap(([f, v]) => (v === undefined ? [`--${f}`] : [`--${f}`, v]))
    // GitHub stores a secret's name in capitals
    return { kind: "name", cli: "gh", args: ["secret", "list", "--json", "name", ...where], names: [gh.name.toUpperCase()], want: gh.verb === "set" }
  }
  words = after(command, /\bvercel\s+env\s+(?:add|rm|remove)\b/i)
  if (words) {
    const [name, target] = plain(words)
    return NAME.test(name ?? "") && (!target || REF.test(target)) ? { kind: "name", cli: "vercel", args: ["env", "ls", ...(target ? [target] : [])], names: [name], want: !/\benv\s+(?:rm|remove)\b/i.test(command) } : undefined
  }
  words = after(command, /\bwrangler\s+secret\s+(?:put|delete)\b/i)
  if (words) {
    const worker = valueOf(words, "--name")
    const environment = valueOf(words, "--env", "-e")
    const name = plain(words)[0]
    return NAME.test(name ?? "") && [worker, environment].every((v) => !v || REF.test(v)) ? { kind: "name", cli: "wrangler", args: ["secret", "list", ...(worker ? ["--name", worker] : []), ...(environment ? ["--env", environment] : [])], names: [name], want: !/\bsecret\s+delete\b/i.test(command) } : undefined
  }
  words = after(command, /\b(?:fly|flyctl)\s+secrets\s+(?:set|unset)\b/i)
  if (words) {
    const app = valueOf(words, "-a", "--app")
    const unset = /\bsecrets\s+unset\b/i.test(command)
    const names = plain(words).filter((w) => w !== app && (unset || w.includes("="))).map((w) => w.split("=")[0])
    return names.length && names.every((n) => NAME.test(n)) && (!app || REF.test(app)) ? { kind: "name", cli: /\bflyctl\b/i.test(command) ? "flyctl" : "fly", args: ["secrets", "list", ...(app ? ["-a", app] : [])], names, want: !unset } : undefined
  }
  words = after(command, /\bvercel\s+dns\s+add\b/i)
  if (words) {
    const [domain, sub, type, value] = plain(words)
    const name = !sub || sub === "@" ? domain : `${sub}.${domain}`
    return /^(?:A|AAAA|CNAME|TXT)$/i.test(type ?? "") && HOSTNAME.test(name ?? "") && value ? { kind: "dns", name, type: type.toUpperCase(), value } : undefined
  }
  return undefined
}

const lower = (s) => String(s).toLowerCase().replace(/\.$/, "")
const saw = (seen, note) => ({ seen, note })
const cannot = (note) => ({ seen: undefined, note })
const failed = (r, what) => cannot(r.missing ? `${what} isn't installed` : `${what} didn't answer (not signed in, or no connection)`)

/** Each check: `prepare` notes what's needed at the moment of the refusal, `look` reads and answers { seen, note }, `says` is it in words */
const CHECKS = {
  pr: {
    says: (c) => `GitHub says pull request ${c.pr} is merged`,
    async look(c, { run }) {
      const r = await run("gh", ["pr", "view", c.pr, ...(c.repo ? ["--repo", c.repo] : []), "--json", "state"])
      let state
      try {
        state = JSON.parse(r.stdout).state
      } catch {
        return failed(r, "gh")
      }
      return r.code === 0 && typeof state === "string" ? saw(state === "MERGED", `pull request ${c.pr} is ${state.toLowerCase()}`) : failed(r, "gh")
    },
  },
  pushed: {
    says: (c) => `${c.to} on ${c.remote} holds the commit it held here when this was written down`,
    async prepare(c, { run }) {
      const r = await run("git", ["rev-parse", "--verify", "-q", `${c.from}^{commit}`])
      return r.code === 0 ? { sha: r.stdout.trim() } : {}
    },
    async look(c, { run }) {
      if (!c.sha) return cannot("which commit was meant wasn't noted")
      const r = await run("git", ["ls-remote", c.remote, `refs/heads/${c.to}`])
      if (r.code !== 0) return failed(r, c.remote)
      const remote = /^[0-9a-f]{40,64}/.exec(r.stdout.trim())?.[0]
      const holds = remote === c.sha || (remote && (await run("git", ["merge-base", "--is-ancestor", c.sha, remote])).code === 0)
      return saw(Boolean(holds), holds ? `${c.to} on ${c.remote} has ${c.sha.slice(0, 9)}` : `${c.to} on ${c.remote} doesn't have ${c.sha.slice(0, 9)} yet`)
    },
  },
  merged: {
    says: (c) => `the branch it was meant for contains ${c.from}`,
    async prepare(c, { run }) {
      const [tip, into] = await Promise.all([run("git", ["rev-parse", "--verify", "-q", `${c.from}^{commit}`]), run("git", ["rev-parse", "--abbrev-ref", "HEAD"])])
      return tip.code === 0 && into.code === 0 && into.stdout.trim() !== "HEAD" ? { sha: tip.stdout.trim(), into: into.stdout.trim() } : {}
    },
    async look(c, { run }) {
      if (!c.sha) return cannot("which commits were meant wasn't noted")
      const { code } = await run("git", ["merge-base", "--is-ancestor", c.sha, `refs/heads/${c.into}`])
      return code > 1 ? cannot("git couldn't compare the branches") : saw(code === 0, `${c.into} ${code === 0 ? "contains" : "doesn't contain"} ${c.from}${code === 0 ? "" : " yet"}`)
    },
  },
  migrations: {
    says: (c) => `\`supabase migration list --linked\` shows ${c.versions.length === 1 ? "the migration" : `all ${c.versions.length} migrations`} on the hosted database`,
    async look(c, { run }) {
      const r = await run("supabase", ["migration", "list", "--linked"])
      const rows = r.stdout.split("\n").map((l) => l.split(/[|│]/).map((x) => x.trim())).filter((x) => x.length >= 3)
      if (r.code !== 0 || !rows.length) return failed(r, "the Supabase CLI")
      const applied = new Set(rows.map(([, remote]) => remote))
      const missing = c.versions.filter((v) => !applied.has(v))
      return saw(!missing.length, missing.length ? `not on the hosted database yet: ${missing.slice(0, 5).join(", ")}` : "every migration is there")
    },
  },
  name: {
    says: (c) => `\`${c.cli} ${c.args.join(" ")}\` ${c.want ? "lists" : "no longer lists"} ${c.names.join(", ")} (names only; whether the value is right isn't checked)`,
    async prepare(c, tools) {
      const { seen } = await CHECKS.name.look({ ...c, unlike: true }, tools)
      return seen === undefined ? {} : { unlike: !seen }
    },
    async look(c, { run }) {
      const r = await run(c.cli, c.args)
      if (r.code !== 0) return failed(r, c.cli)
      const listed = (name) => new RegExp(`(?:^\\s*|"name"\\s*:\\s*")${name}(?:"|\\s|$)`, "m").test(r.stdout)
      const off = c.names.filter((n) => listed(n) !== c.want)
      if (off.length) return saw(false, `${off.join(", ")} ${c.want ? "isn't there yet" : "is still there"}`)
      return c.unlike ? saw(true, `${c.names.join(", ")} ${c.want ? "is there" : "is gone"}`) : cannot(`${c.names.join(", ")} ${c.want ? "was there" : "was gone"} before this step, or Kriya couldn't look then, so it can't tell whether you did it`)
    },
  },
  dns: {
    says: (c) => `a DNS lookup of ${c.name} gives ${c.type} ${c.value}`,
    async look(c, { resolve = lookup }) {
      let found
      try {
        found = (await resolve(c.name, c.type)).flat().map(lower)
      } catch {
        return cannot("the DNS lookup didn't answer")
      }
      return saw(found.includes(lower(c.value)), found.length ? `${c.name} has ${c.type} ${found.slice(0, 3).join(", ")}` : `${c.name} has no ${c.type} record yet`)
    },
  },
}

async function lookup(name, type) {
  try {
    return await dns.resolve(name, type)
  } catch (error) {
    if (["ENOTFOUND", "ENODATA"].includes(error?.code)) return []
    throw error
  }
}

const BEFORE = [
  [/migrations?|schema|database/, "You're linked to the right project, and there is a backup you can go back to."],
  [/environment variables|secrets/, "You have the value at hand, and this is the right environment. Type the value yourself; Kriya doesn't keep it."],
  [/DNS|domains/, "Write down the present record, so you can put it back."],
  [/merges|shared branch/, "Its checks are green, and nobody else is about to push there."],
  [/deletes/, "Nothing still uses it. This can't be undone."],
  [/rolls/, "The version before is one you want back."],
]

/** One command as a step. A secret's value written into it isn't kept. */
export function stepOf(command, why, root, now = () => new Date()) {
  const gh = ghSecret(String(command))
  const text = (gh ? ghText(gh) : String(command)).trim().replace(/(\b(?:secrets\s+set|config:set)\b)([^\n;&|]*)/gi, (_, head, rest) => head + rest.replace(/(\s[A-Za-z_]\w*=)(?:"[^"]*"|'[^']*'|\S+)/g, "$1<value>")).replace(/(\bnetlify\s+env:set\s+\S+\s+)(?!-)(?:"[^"]*"|'[^']*'|\S+)/gi, "$1<value>").slice(0, 500)
  const check = checkFor(String(command), root)
  return {
    id: createHash("sha256").update(text).digest("hex").slice(0, 12),
    command: text,
    why,
    at: now().toISOString(),
    state: "open",
    before: BEFORE.find(([re]) => re.test(why ?? ""))?.[1] ?? "Read the command once more: it changes something outside this computer.",
    after: check ? CHECKS[check.kind].says(check) : "Kriya has no read-only way to see this: look yourself, then say it's done.",
    ...(check && { check }),
  }
}

/** The person's commands in one refused line: each its own, or the line as it is when it holds one */
export function split(command, personsOnly) {
  const parts = []
  let from = 0
  for (const m of command.matchAll(/"[^"]*"|'[^']*'|(&&|\|\||;|\n)/g))
    if (m[1]) {
      parts.push(command.slice(from, m.index))
      from = m.index + m[0].length
    }
  const mine = [...parts, command.slice(from)].map((p) => p.trim()).filter((p) => personsOnly(p))
  return mine.length > 1 ? mine.map((p) => [p, personsOnly(p)]) : [[command, personsOnly(command)]]
}

const MAX_STEPS = 50
/** The list with one more step: the same command isn't listed twice, and a list that is all done starts over */
export function withStep(list, step) {
  const kept = list.some((s) => s.state === "open") ? list : []
  const at = kept.findIndex((s) => s.id === step.id)
  if (at >= 0) return kept.map((s, i) => (i === at && s.state !== "open" ? step : s))
  return [...kept, step].slice(-MAX_STEPS)
}

/** What a check needs from the moment of the refusal, noted once */
export async function prepared(step, tools) {
  const prepare = step.check && CHECKS[step.check.kind]?.prepare
  return prepare ? { ...step, check: { ...step.check, ...(await prepare(step.check, tools)) } } : step
}

/** The step after its check looked: `verified` when it saw it. @returns {Promise<{ step: object, seen?: boolean }>} */
export async function looked(step, tools, now = () => new Date()) {
  const check = step.check && CHECKS[step.check.kind]
  if (!check || step.state === "verified" || step.state === "ran") return { step }
  const { seen, note } = await check.look(step.check, tools)
  return { seen, step: seen ? { ...step, state: "verified", note, doneAt: now().toISOString() } : { ...step, note } }
}

/** `waiting for you: X of Y`, or how the steps were closed; nothing without steps */
export function waitingText(list) {
  if (!list.length) return ""
  const open = list.filter((s) => s.state === "open").length
  if (open) return `waiting for you: ${open} of ${list.length}`
  const said = list.filter((s) => s.state === "said").length
  return `your steps: all ${list.length} done${said ? `, ${said} on your word` : " and checked"}`
}

/** A step's state in words */
export const stateText = (step) => (step.state === "verified" ? "done, checked" : step.state === "said" ? SAID : step.state === "ran" ? "done by Kriya, with your approval" : "waiting for you")
