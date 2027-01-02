import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { chmodSync, closeSync, copyFileSync, createWriteStream, existsSync, lstatSync, mkdirSync, openSync, readdirSync, realpathSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from "node:fs"
import { basename, dirname, join, relative, resolve } from "node:path"

import { redact } from "../plugins/repo/repo.js"
import { topAgent } from "./auto-safety.js"
import { ignoredPaths } from "./checkpoints.js"
import { kriyaHome, writeAtomic } from "./paths.js"
import { canonicalPath, projectRoot } from "./skill-switches.js"
import { databasesInEnv, isLocalDatabase, readStack, shownDatabase } from "./stack.js"
import { projectKey } from "./runrecord.js"

// Undo for local data (Harness 4.0 H4-06). A checkpoint holds the files git sees, and a local database is one of the
// files it doesn't, or no file at all: `kriya undo` after a reset gave the code back and not the afternoon of test data.
// So before a shell command that can destroy local data, that data is copied: the SQLite files git ignores, and the
// Postgres database the person confirmed with `kriya stack use --db`.
//
// - Only this computer's data. A hosted database is never opened, dumped or restored (WD-22).
// - No snapshot is said before the command runs. A copy that couldn't be put back later counts as no snapshot.
// - Copies hold real data: ~/.kriya/data, owner-only, MAX_BYTES each, KEEP a project, gone after KEEP_DAYS days.
// - Putting one back is the person's (`kriya undo --data`), and keeps the present state first.
//
// shortcut: commands are read as written. A program of the project's own that deletes rows is seen only when its name
// or its package script says so, a deletion run as another user isn't seen, and MySQL, MongoDB and the like aren't
// covered; add an engine when a project needs one.

export const MAX_BYTES = 200 * 1024 * 1024
export const KEEP = 10
export const KEEP_DAYS = 7
const DAY = 86_400_000
const TOOL_MS = 120_000
const NESTING = 4

export class DataError extends Error {}

const slashes = (path) => path.replaceAll("\\", "/")
const sizeText = (bytes) => (bytes >= 1024 * 1024 ? `${Math.round(bytes / 1024 / 1024)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`)
const text = (file, limit = 1024 * 1024) => {
  try {
    return statSync(file).size <= limit ? readFileSync(file, "utf8") : ""
  } catch {
    return ""
  }
}

/* ───────────────── the project's SQLite files ───────────────── */

const SKIP = new Set(["node_modules", ".git", ".hg", ".venv", "venv", "target", "vendor", "__pycache__", "Pods", ".gradle"])
const SQLITE = /\.(?:db|db3|sqlite|sqlite3|s3db)$/i
const SIDECAR = /-(?:wal|shm|journal)$/

/** Whether a file starts as SQLite writes it; an empty file is a database nobody has written to */
function isSqlite(file) {
  const head = Buffer.alloc(16)
  try {
    const fd = openSync(file, "r")
    const read = readSync(fd, head, 0, 16, 0)
    closeSync(fd)
    return read === 0 || head.toString("latin1") === "SQLite format 3\0"
  } catch {
    return false
  }
}

function sqliteFiles(root) {
  const found = []
  let queue = [root]
  for (let depth = 0, seen = 0; queue.length && depth <= 6; depth++) {
    const next = []
    for (const dir of queue) {
      if (seen++ > 4000) return found
      let entries
      try {
        entries = readdirSync(dir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const e of entries) {
        if (e.isDirectory()) SKIP.has(e.name) || next.push(join(dir, e.name))
        else if (e.isFile() && SQLITE.test(e.name)) found.push(slashes(relative(root, join(dir, e.name))))
      }
    }
    queue = next
  }
  return found.sort()
}

/* ───────────────── what a command would destroy ───────────────── */

const blank = (s) => "_".repeat(s.length)
/** The command with quoted text and here-documents blanked, position for position: what's left is shell */
const shellOf = (raw) => raw.replace(/<<-?\s*(["']?)(\w+)\1[\s\S]*?\n\s*\2(?=\s|$)/g, blank).replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, blank)

function segments(raw) {
  const shell = shellOf(raw)
  const out = []
  let from = 0
  let piped = false
  for (const m of [...shell.matchAll(/&&|\|\||(?<!>)&(?!>)|[;|\n]/g), { 0: "", index: shell.length }]) {
    out.push({ raw: raw.slice(from, m.index), shell: shell.slice(from, m.index), piped })
    piped = m[0] === "|"
    from = m.index + m[0].length
  }
  return out
}

const words = (raw) =>
  [...raw.matchAll(/(?:[^\s"'\\]|\\[\s\S]|"(?:[^"\\]|\\.)*"|'[^']*')+/g)].map(([w]) => w.replace(/'([^']*)'|"((?:[^"\\]|\\.)*)"/g, (_, a, b) => a ?? b).replace(/\\(\s)/g, "$1"))

// What may stand in front of the program that does the work
const WRAPPERS = /^(?:[({!]+|\w+=.*|time|env|command|exec|nohup|xargs|npx|bunx|pnpx|--|-y|--yes|--no-install)$/i
const PAIRS = /^(?:pnpm (?:exec|dlx)|yarn (?:exec|dlx)|npm exec|bun x|bundle exec|poetry run|uv run|pipenv run)$/i
function program(list) {
  let rest = list.map((w, i) => (i ? w : w.replace(/^[({!]+/, "")))
  for (;;) {
    if (/^(?:env|xargs|sudo|timeout|nice)$/.test(rest[0])) {
      const wrapper = rest.shift()
      if (wrapper === "env" && rest.some(w => /^(-C|--chdir)/.test(w))) throw new DataError("Cannot establish the wrapper folder.")
      while (rest[0]?.startsWith("-")) {
        if (/^(-u|-n|-P|-I|-s|--user|--unset)$/.test(rest.shift())) rest.shift()
      }
      if (wrapper === "timeout") rest.shift()
    } else if (rest.length && (!rest[0] || WRAPPERS.test(rest[0]))) rest = rest.slice(1)
    else if (rest.length > 1 && PAIRS.test(`${rest[0]} ${rest[1]}`)) rest = rest.slice(2)
    else break
  }
  return { name: slashes(rest[0] ?? "").replace(/^.*\//, "").replace(/\.(?:exe|cmd)$/i, "").toLowerCase(), path: rest[0] ?? "", args: rest.slice(1) }
}

// These only read or print; what they mention isn't what they do
const READS = /^(?:git|gh|grep|egrep|rg|ag|cat|bat|echo|printf|head|tail|less|more|ls|awk|sed|wc|man|which|type|code|diff|jq|curl|wget|vim|vi|nano|touch|mkdir|chmod|cd|export|write-output|write-host|get-content|select-string|get-childitem)$/
const REMOVES = /^(?:rm|unlink|shred|truncate|del|erase|rmdir|rd|ri|remove-item|trash|rimraf|tee)$/
const OVERWRITES = /^(?:cp|mv|rsync|install|copy|move|copy-item|move-item)$/
const SQL_WIPES = /\bdrop\s+(?:table|database|schema|column|owned)\b|\btruncate\s+(?!-)["\w]|\bdelete\s+from\b|\balter\s+table\s+\S+\s+drop\s+(?!constraint|not\b|default|expression|identity)|(?:^|["'\s])\.restore\b/i
const SQL_CLIENT = /(?:^|[\s/])(?:psql|pgcli|sqlite3?|litecli|usql)(?:\.exe)?(?=\s|$)|\bprisma\s+db\s+execute\b|\bwrangler\s+d1\s+execute\b/i
const INLINE = /^(?:node|deno|bun|tsx|ts-node|python[\d.]*|ruby|php|perl)$/

// A database tool's own word for starting over or going back. "postgres": only that; "any": whichever the project uses
const RESETS = [
  [/\bsupabase\b.*\s(?:db\s+reset|stop\b.*\s--no-backup|migration\s+down)\b/, "postgres"],
  [/(?:^|[\s/])dropdb(?:\.exe)?\s/, "postgres"],
  [/(?:^|[\s/])pg_restore\b.*\s(?:--clean|-c)\b/, "postgres"],
  [/\bdocker(?:-|\s+)compose\b.*\sdown\b.*\s(?:-v|--volumes)\b|\bdocker\s+volume\s+(?:rm|prune)\b/, "volumes"],
  [/\bprisma\b.*\s(?:migrate\s+reset|db\s+push\b.*\s--(?:force-reset|accept-data-loss))\b/, "any"],
  [/\bdrizzle-kit\s+push\b.*\s--force\b/, "any"],
  [/\bknex\b.*\smigrate:(?:rollback|down)\b/, "any"],
  [/\bsequelize(?:-cli)?\b.*\sdb:(?:drop|migrate:undo)/, "any"],
  [/\btypeorm\b.*\s(?:schema:drop|migration:revert)\b/, "any"],
  [/\b(?:rails|rake)\b.*\sdb:(?:drop|reset|rollback|purge|setup|schema:load|truncate_all|seed:replant|migrate:(?:reset|redo|down))\b/, "any"],
  [/\bmanage\.py\s+(?:flush|reset_db)\b|\bmanage\.py\s+migrate\s+\S+\s+zero\b/, "any"],
  [/\balembic\b.*\sdowngrade\b|\bflask\s+db\s+downgrade\b/, "any"],
  [/\bartisan\s+(?:migrate:(?:fresh|refresh|reset|rollback)|db:wipe)\b/, "any"],
  [/\bmix\s+ecto\.(?:drop|reset|rollback)\b/, "any"],
  [/\b(?:dbmate|goose)\b.*\s(?:drop|down|down-to|rollback|reset)\b|\bflyway\b.*\sclean\b/, "any"],
]
const STORE = "(?:db|database|data|pg|postgres|sqlite|schema)"
const START_OVER = "(?:reset|drop|wipe|fresh|nuke|recreate|destroy|clean|clear|truncate|rollback|purge)"
// `make db-reset`, `./scripts/reset-db.sh`: the project's own name for it
const NAMED = new RegExp(`(?:^|[/:._-])(?:${STORE}[:._-]?${START_OVER}|${START_OVER}[:._-]?${STORE})(?=$|[:._-])`, "i")
const RUNNERS = /^(?:npm|pnpm|yarn|bun|make|just|task|rake|node|deno|tsx|ts-node|python[\d.]*|ruby|php|sh|bash|zsh|pwsh|powershell)$/

/** A script of the nearest package.json, with the folder it runs in */
function packageScript(name, base, root) {
  for (let dir = base; ; dir = dirname(dir)) {
    const pkg = text(join(dir, "package.json"))
    if (pkg) {
      try {
        const body = JSON.parse(pkg).scripts?.[name]
        return typeof body === "string" ? { body, dir } : undefined
      } catch {
        return undefined
      }
    }
    if (dir === root || dirname(dir) === dir) return undefined
  }
}

/**
 * The local data a shell command can destroy, read from its words, the package scripts, shell scripts and .sql files it names.
 * @returns {undefined | { files: string[], postgres: boolean, any: boolean, volumes: boolean, target: { urls: string[], host?: string, port?: string, db?: string, supabase?: boolean, linked?: boolean } }}
 *   files: SQLite files below the project; any: a reset by a tool that works on whichever database the project uses
 */
export function dataAtRisk(command, { cwd, root = projectRoot(cwd), depth = 0, files } = {}) {
  const raw = String(command ?? "").replace(/\\\r?\n/g, " ")
  if (!raw.trim()) return undefined
  const found = { files: new Set(), postgres: false, any: false, volumes: false, target: { urls: [] } }
  const all = files ?? sqliteFiles(root)
  const every = () => all.forEach((f) => found.files.add(f))
  let base = canonicalPath(cwd)
  const requireScope = () => {
    if (!base) throw new DataError("Cannot resolve the data folder.")
    if (base !== root && !slashes(base).startsWith(slashes(root) + "/")) throw new DataError("Folder outside the snapshot scope.")
  }

  /** The databases at a path a command names: the file, a folder that holds some, a pattern */
  const at = (word) => {
    if (!word || word.startsWith("-")) return
    if (word.includes("$")) {
      if (SQLITE.test(word) || all.length) throw new DataError("Cannot resolve a variable data path.")
      return
    }
    const path = slashes(word).replace(SIDECAR, "")
    const glob = /[*?]/.test(path)
    const full = slashes(glob ? resolve(base, path) : canonicalPath(resolve(base, path)))
    if (SQLITE.test(full) && !full.startsWith(slashes(root) + "/")) throw new DataError("Database outside the snapshot scope.")
    const pattern = glob && new RegExp(`^${full.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*+/g, "[^/]*").replace(/\?/g, "[^/]")}$`)
    for (const f of all) {
      const file = slashes(join(root, f))
      if (pattern ? pattern.test(file) : file === full || file.startsWith(`${full}/`)) found.files.add(f)
    }
    // A database with no telling name
    if (!glob && !SQLITE.test(full) && full.startsWith(`${slashes(root)}/`) && statSync(full, { throwIfNoEntry: false })?.size && isSqlite(full)) found.files.add(slashes(relative(root, full)))
  }
  const inner = (body, dir) => {
    if (depth >= NESTING) return
    const more = dataAtRisk(body, { cwd: dir, root, depth: depth + 1, files: all })
    if (!more) return
    more.files.forEach((f) => found.files.add(f))
    for (const key of ["postgres", "any", "volumes"]) found[key] ||= more[key]
    if (["host", "port", "db"].some(k => more.target[k] && found.target[k] && more.target[k] !== found.target[k])) found.target.ambiguous = true
    found.target = { ...found.target, ...more.target, urls: [...found.target.urls, ...more.target.urls] }
  }

  for (const m of raw.matchAll(/\$\(([^()]*)\)|\x60([^\x60]+)\x60/g)) inner(m[1] ?? m[2], base)
  const parts = segments(raw)
  const scopes = []
  let pipeline = ""
  let closing = 0
  for (const part of parts) {
    while (closing > 0) {
      if (scopes.length) base = scopes.pop()
      closing--
    }
    for (const _ of part.shell.match(/^\s*(\(+)/)?.[1] ?? "") scopes.push(base)
    closing = part.shell.match(/(\)+)\s*$/)?.[1]?.length ?? 0
    pipeline = part.piped ? pipeline + " " + part.raw : part.raw
    const line = part.raw.trim().replace(/^[({]+|[)}]+$/g, "")
    const { name, path, args } = program(words(line))
    for (const m of part.shell.matchAll(/(?:^|[^>])>\|?\s*([^\s>&]+)/g)) {
      requireScope()
      at(words(part.raw.slice(m.index + m[0].length - m[1].length))[0])
    }
    if (!name || /\s--(?:help|dry-run)\b/.test(part.shell)) continue
    if (/^(?:cd|pushd|set-location)$/.test(name)) {
      // Resolve only as far as possible. A folder matters when a later command can alter data.
      base = base && args[0] && !args[0].includes("$") ? canonicalPath(resolve(base, args[0])) : null
      continue
    }
    if (name === "git") {
      const flags = args.filter((a) => a.startsWith("-"))
      const has = (letter, long) => flags.some((f) => (f.startsWith("--") ? f === long : f.includes(letter)))
      if (args.includes("clean") && has("f", "--force") && (has("x") || has("X")) && !has("n")) {
        requireScope()
        at(".")
      }
      continue
    }
    if (READS.test(name) || name === "pwd") continue
    const named = args.filter((a) => !a.startsWith("-"))
    // Only a fresh temporary directory with literal child names can bypass unresolved removal.
    if (!base && !all.length && name === "rm" && parts.length === 3 && part === parts[2] && !part.piped) {
      const temp = parts[0].raw.trim().match(/^(\w+)=\$\(mktemp\s+-d\)$/)?.[1]
      const cd = words(parts[1].raw)
      if (temp && cd.length === 2 && cd[0] === "cd" && cd[1] === "$" + temp && named.length &&
          args.every(a => /^-[rfR]+$/.test(a) || (/^\w[\w.-]*$/.test(a) && !SQLITE.test(a.replace(SIDECAR, "")) && !existsSync(join(cwd, a))))) continue
    }
    // The copy destination is resolved and checked by at(), even from outside the project.
    const copy = base && name === "cp" && args.length === 2 && named.length === 2 &&
      !SQLITE.test(named[0].replace(SIDECAR, "")) && !named.some(a => /[$*?]/.test(a))
    if (!copy) requireScope()
    if (REMOVES.test(name)) {
      if (named.length) named.forEach(at)
      else if (part.piped) every()
      continue
    }
    if (OVERWRITES.test(name)) {
      const to = named.pop()
      const folder = to && statSync(resolve(base, to), { throwIfNoEntry: false })?.isDirectory()
      if (folder) named.forEach((from) => at(join(to, basename(from))))
      else at(to)
      continue
    }
    if (name === "find" && /\s-delete\b|\s-exec\s+(?:rm|unlink)\b/.test(part.shell)) {
      const like = args.flatMap((a, k) => (/^-i?name$/.test(a) ? [new RegExp(`^${String(args[k + 1]).replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "i")] : []))
      for (const f of all) if (!like.length || like.some((re) => re.test(basename(f)))) found.files.add(f)
      continue
    }
    if (/^(?:bash|sh|zsh|dash|pwsh|powershell|cmd|eval)$/.test(name)) for (const m of part.raw.matchAll(/'([^']*)'|"((?:[^"\\]|\\.)*)"/g)) inner((m[1] ?? m[2]).replace(/\\(["\\$`])/g, "$1"), base)

    // SQL, typed here, piped in, or in a file the command names
    const typed = pipeline
    const client = SQL_CLIENT.test(" " + shellOf(line))
    const sql = client ? `${typed}\n${words(typed).map((w) => w.replace(/^<|^--file=/, "")).filter((w) => /\.sql$/i.test(w)).map((w) => text(resolve(base, w))).join("\n")}` : ""
    if (client && SQL_WIPES.test(sql)) {
      if (/\b(?:sqlite3?|litecli|wrangler)\b/i.test(part.shell)) {
        const before = found.files.size
        args.forEach(at)
        if (found.files.size === before) every()
      } else if (/\bprisma\b/.test(part.shell)) found.any = true
      else found.postgres = true
      found.target.db ??= /\bdrop\s+database\s+(?:if\s+exists\s+)?"?([\w-]+)/i.exec(sql)?.[1]
    } else if (INLINE.test(name) && (/\s(?:-e|-c|-r|-p|--eval|--print|eval)\b/.test(part.shell) || /<</.test(part.raw)) && SQL_WIPES.test(typed)) found.any = true

    const engine = RESETS.find(([re]) => re.test(" " + shellOf(line)))?.[1]
    if (engine) found[engine] = true
    if (engine === "volumes") found.postgres = true

    // The project's own scripts: read where they can be, else judged by their names
    if (/^(?:npm|pnpm|yarn|bun)$/.test(name)) {
      const script = named.find((a) => !/^run(?:-script)?$/.test(a))
      const body = script && packageScript(script, base, root)
      if (body) inner(body.body, body.dir)
    }
    const script = [path, ...args].find((w) => /\.sh$/.test(w))
    if (script && !script.includes("$")) inner(text(resolve(base, script), 100_000), base)
    const own = RUNNERS.test(name) || /[\\/]|\.(?:sh|[cm]?[jt]s|py|rb|ps1)$/i.test(path)
    if (!engine && !client && own && [path, ...args].map(slashes).some((w) => NAMED.test(w) && !/(?:^|[/._-])(?:tests?|spec)(?:$|[/._-])/i.test(w))) found.any = true

    // Where the command itself says which Postgres it means
    found.target.urls.push(...(part.raw.match(/\bpostgres(?:ql)?:\/\/[^\s"'`]+/g) ?? []))
    if (/\bsupabase\b/.test(part.shell)) Object.assign(found.target, { supabase: true, ...(/\s--linked\b/.test(part.shell) && { linked: true }) })
    if (/^(?:psql|dropdb|pg_restore)$/.test(name) && found.postgres) {
      const value = (short, long) => {
        const k = args.findIndex((a) => a === short || a === long)
        return k >= 0 ? args[k + 1] : args.find((a) => a.startsWith(`${long}=`))?.slice(long.length + 1)
      }
      for (const [key, flag] of [["host", "-h"], ["port", "-p"]]) {
        const v = value(flag, "--" + key)
        if (v && found.target[key] && found.target[key] !== v) found.target.ambiguous = true
        found.target[key] ??= v
      }
      const positional = args.find((a, k) => !a.startsWith("-") && !/^-[UhpcfdvPFRTonLj]$|^--(?:username|host|port|command|file|dbname|set|variable)$/.test(args[k - 1] ?? "") && !/^<|\.(?:sql|dump)$|:\/\//.test(a))
      const db = [value("-d", "--dbname"), positional].find((d) => d && !d.includes("://"))
      if (db && found.target.db && db !== found.target.db) found.target.ambiguous = true
      found.target.db ??= db
    }
  }
  if (found.any) every()
  if (!found.files.size && !found.postgres && !found.any) return undefined
  return { ...found, files: [...found.files].sort() }
}

/* ───────────────── the Postgres a command means ───────────────── */

const CONFIRM = "kriya stack use --db postgresql://…@127.0.0.1:<port>/<name>"
const partsOf = (url) => {
  const u = new URL(url)
  return { port: u.port || "5432", db: decodeURIComponent(u.pathname.slice(1)) }
}

/** Why the confirmed database isn't, or can't be shown to be, the one a command would destroy; undefined when it is */
function notThatOne(target, confirmed, root) {
  if (target.ambiguous) return "more than one database is targeted"
  const inEnv = target.urls.length || target.supabase || target.db || target.host ? [] : databasesInEnv(root)
  if (target.linked || target.urls.some((u) => !isLocalDatabase(u)) || (target.host && !target.host.startsWith("/") && !isLocalDatabase(`postgres://${target.host}/x`)))
    return "that database isn't on this computer, and Kriya never copies or restores a hosted one"
  const away = inEnv.find((e) => !isLocalDatabase(e.url))
  if (away) return `${away.variable} in ${away.file} isn't on this computer, so the command may reach a hosted database, which Kriya never copies or restores`
  if (!confirmed) return `no local database is confirmed for this project (${CONFIRM})`
  const mine = partsOf(confirmed)
  const other = "it isn't the database you confirmed with kriya stack use --db"
  const urls = target.urls.length ? target.urls : inEnv.map((e) => e.url)
  if (urls.length) return urls.map(partsOf).every((u) => u.port === mine.port && u.db === mine.db) ? undefined : other
  if (target.supabase && !target.db) return mine.port === (/^\[db\][^[]*?^\s*port\s*=\s*(\d+)/ms.exec(text(join(root, "supabase", "config.toml")))?.[1] ?? "54322") ? undefined : other
  return (target.db && target.db !== mine.db) || (target.port && target.port !== mine.port) ? other : undefined
}

/** Runs one of Postgres's own programs; `stdoutTo` writes what it prints to a private file, up to `maxBytes` */
export function runTool(tool, args, { env, stdoutTo, maxBytes = MAX_BYTES } = {}) {
  return new Promise((done) => {
    const child = spawn(tool, args, { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, timeout: TOOL_MS })
    const file = stdoutTo && createWriteStream(stdoutTo, { mode: 0o600 })
    let stdout = ""
    let stderr = ""
    let bytes = 0
    let tooLarge = false
    let failed
    file?.on("error", (error) => {
      failed = error
      child.kill()
    })
    child.stdout.on("data", (chunk) => {
      bytes += chunk.length
      if (bytes > maxBytes) {
        tooLarge = true
        child.kill()
      } else if (!file) stdout += chunk
      else if (!file.write(chunk)) {
        child.stdout.pause()
        file.once("drain", () => child.stdout.resume())
      }
    })
    child.stderr.on("data", (chunk) => (stderr = (stderr + chunk).slice(0, 20_000)))
    child.on("error", (error) => (file?.destroy(), done(error.code === "ENOENT" ? { missing: true } : { code: 1, stdout, stderr: error.message })))
    child.on("close", (code, signal) => {
      const end = () => done(tooLarge ? { tooLarge } : { code: failed ? 1 : code, stdout, stderr: failed ? failed.message : signal ? `it took longer than ${TOOL_MS / 1000} seconds` : stderr })
      if (file && !failed) file.end(end)
      else end()
    })
  })
}

/** The address without its password, and the environment that carries it instead: an argument is there for every program to read */
function connection(url) {
  const u = new URL(url)
  const password = decodeURIComponent(u.password) || u.searchParams.get("password")
  u.password = ""
  u.searchParams.delete("password")
  // PGHOSTADDR, PGSERVICE and the rest could send the tool somewhere else than the address says
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^PG(?!PASSFILE$)/i.test(k)))
  return { url: u.href, env: { ...env, LC_ALL: "C", PGCONNECT_TIMEOUT: "10", ...(password && { PGPASSWORD: password }) } }
}

const saidBy = (tool, r) => (r.missing ? `${tool} isn't installed (it comes with Postgres's client programs)` : (r.stderr.split("\n").find((l) => l.trim()) ?? `${tool} failed`).trim().slice(0, 300))

/** Dumps the confirmed database, and makes sure this role could put the dump back; the reason it can't otherwise */
async function dumpPostgres(url, file, { tools, maxBytes }) {
  const { url: at, env } = connection(url)
  const dump = await tools("pg_dump", ["--format=custom", "--no-password", `--dbname=${at}`], { env, stdoutTo: file, maxBytes })
  if (dump.tooLarge) return `it is larger than ${sizeText(maxBytes)}`
  if (dump.missing || dump.code !== 0) return saidBy("pg_dump", dump)
  const list = await tools("pg_restore", ["--list", file], { env })
  if (list.missing || list.code !== 0) return saidBy("pg_restore", list)
  const role = await tools("psql", ["-X", "-At", "-F", " ", "--no-password", "-c", "select rolsuper, rolname from pg_roles where rolname = current_user", at], { env })
  if (role.missing || role.code !== 0) return saidBy("psql", role)
  const [superuser, name] = role.stdout.trim().split(" ")
  if (superuser === "t") return undefined
  const entries = list.stdout.split("\n").filter((l) => /^\d+;/.test(l))
  const extension = entries.map((l) => /\sEXTENSION - (\S+)/.exec(l)?.[1]).find(Boolean)
  const owner = entries.filter((l) => !/\s(?:EXTENSION|COMMENT) - /.test(l)).map((l) => l.trim().split(" ").at(-1)).find((o) => o !== name && o !== "pg_database_owner")
  return owner || extension ? `${name} couldn't put it back, since ${owner ? `parts of it belong to ${owner}` : `it uses the extension ${extension}`}; confirm it with a superuser's address to have it saved` : undefined
}

// Every schema goes and comes back as the snapshot had it, in one transaction: a table made since that points at an old
// one would stop pg_restore --clean, and a failure anywhere leaves the database as it was
const PRELUDE = `SET lock_timeout = '10s';
SET client_min_messages = warning;
DO $$ DECLARE s text; BEGIN
  FOR s IN SELECT nspname FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema' LOOP
    EXECUTE format('DROP SCHEMA %I CASCADE', s);
  END LOOP;
  CREATE SCHEMA public;
  IF current_setting('server_version_num')::int >= 150000 THEN
    ALTER SCHEMA public OWNER TO pg_database_owner;
    GRANT USAGE ON SCHEMA public TO PUBLIC;
  ELSE
    GRANT ALL ON SCHEMA public TO PUBLIC;
  END IF;
END $$;
`

async function restorePostgres(url, file, tools) {
  const { url: at, env } = connection(url)
  const prelude = `${file}.prelude.sql`
  const script = `${file}.restore.sql`
  try {
    writeFileSync(prelude, PRELUDE, { mode: 0o600 })
    writeFileSync(script, "", { mode: 0o600 })
    const made = await tools("pg_restore", ["--clean", "--if-exists", `--file=${script}`, file], { env })
    if (made.missing || made.code !== 0) throw new DataError(saidBy("pg_restore", made))
    const done = await tools("psql", ["-X", "-q", "--no-password", "-v", "ON_ERROR_STOP=1", "--single-transaction", `--file=${prelude}`, `--file=${script}`, at], { env })
    if (done.missing || done.code !== 0) throw new DataError(saidBy("psql", done))
  } finally {
    for (const f of [prelude, script]) rmSync(f, { force: true })
  }
}

/* ───────────────── SQLite, by its own backup ───────────────── */

/** SQLite's own copy: whole while an app has the file open, and safe to write into a file an app has open */
async function copySqlite(from, to) {
  const { backup, DatabaseSync } = await import("node:sqlite")
  const source = new DatabaseSync(from, { readOnly: true })
  try {
    // A file that only looks like a database fails here, before anything is written
    for (let tries = 0; ; tries++)
      try {
        source.prepare("SELECT count(*) FROM sqlite_master").get()
        return void (await backup(source, to))
      } catch (error) {
        // Held for a moment by an app that's writing; Node words a refused backup as "not an error"
        if (!/not an error|locked|busy/i.test(error.message)) throw error
        if (tries >= 10) throw new Error("another program is using it")
        await new Promise((next) => setTimeout(next, 200))
      }
  } finally {
    source.close()
  }
}

/** A file with a database's name that isn't SQLite (an encrypted one): the bytes, if nothing wrote to it meanwhile */
function copyStill(from, to) {
  const mark = () => (({ size, mtimeMs }) => `${size}:${mtimeMs}`)(statSync(from))
  const before = mark()
  copyFileSync(from, to)
  if (mark() !== before) throw new Error("another program was writing to it")
}

/* ───────────────── snapshots ───────────────── */

const home = () => join(kriyaHome(), "data")
const projectFolder = (root) => join(home(), projectKey(root))

function readEntry(folder) {
  try {
    const entry = JSON.parse(readFileSync(join(folder, "entry.json"), "utf8"))
    return Array.isArray(entry.items) ? { ...entry, folder } : undefined
  } catch {
    return undefined
  }
}

const foldersIn = (dir) => {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(dir, e.name))
  } catch {
    return []
  }
}
const newestFirst = (a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id)

/** This project's data snapshots, newest first */
export const listData = (cwd) => foldersIn(projectFolder(projectRoot(cwd))).map(readEntry).filter(Boolean).sort(newestFirst)

/** Deletes snapshots older than KEEP_DAYS in every project, and a project's oldest past KEEP */
export function pruneData(now = new Date()) {
  for (const project of foldersIn(home())) {
    const folders = foldersIn(project).map((folder) => ({ folder, entry: readEntry(folder) }))
    const extra = folders.map((f) => f.entry).filter(Boolean).sort(newestFirst).slice(KEEP).map((e) => e.folder)
    for (const { folder, entry } of folders) {
      // Without its record, one is being written now or was cut off
      const at = entry ? Date.parse(entry.at) : statSync(folder).mtimeMs
      if (extra.includes(folder) || now.getTime() - at > KEEP_DAYS * DAY) rmSync(folder, { recursive: true, force: true })
    }
  }
}

/** Copies databases into one entry: { entry?, missing: [{ name, why }] } */
async function keep({ root, files, db, about, tools, maxBytes, now }) {
  // A second undo must select the state saved by the first, even on a clock tick tie.
  const previous = Date.parse(listData(root)[0]?.at)
  const time = now()
  const at = previous >= time.getTime() ? new Date(previous + 1) : time
  const id = `${at.toISOString().replace(/[-:.]/g, "")}-${randomUUID().slice(0, 8)}`
  const folder = join(projectFolder(root), id)
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const items = []
  const missing = []
  const add = async (name, item, copy) => {
    const file = `${items.length + missing.length + 1}.${item.engine === "sqlite" ? "db" : "dump"}`
    const path = join(folder, file)
    let why
    try {
      why = await copy(path)
      if (!why) chmodSync(path, 0o600)
    } catch (error) {
      why = `it couldn't be read (${String(error?.message ?? error).split("\n")[0].slice(0, 160)})`
    }
    if (why) {
      rmSync(path, { force: true })
      missing.push({ name, why })
    } else items.push({ name, file, bytes: statSync(path).size, ...item })
  }
  for (const rel of files) {
    const path = join(root, rel)
    const { size, mode } = statSync(path)
    const log = statSync(`${path}-wal`, { throwIfNoEntry: false })?.size ?? 0
    await add(rel, { engine: "sqlite", mode: mode & 0o777 }, async (to) => (size + log > maxBytes ? `it is larger than ${sizeText(maxBytes)}` : isSqlite(path) ? copySqlite(path, to) : copyStill(path, to)))
  }
  if (db) await add(shownDatabase(db), { engine: "postgres", ...partsOf(db) }, (to) => dumpPostgres(db, to, { tools, maxBytes }))
  if (!items.length) {
    rmSync(folder, { recursive: true, force: true })
    return { missing }
  }
  const entry = { version: 1, id, root, at: at.toISOString(), ...about, items }
  writeAtomic(join(folder, "entry.json"), `${JSON.stringify(entry, null, 2)}\n`)
  if (about.kind !== "undo") pruneData(at)
  return { entry: { ...entry, folder }, missing }
}

const shownCommand = (command) => redact(String(command)).replace(/(:\/\/[^\s:/@]*:)[^\s/@]+@/g, "$1****@").replace(/\s+/g, " ").trim().slice(0, 200)

/**
 * Saves the local data a command is about to destroy; undefined when it destroys none that a checkpoint doesn't hold.
 * @returns {Promise<undefined | { entry?: object, missing: { name: string, why: string }[] }>}
 */
export async function saveData({ cwd, sessionId, command, ref, tree, tools = runTool, maxBytes = MAX_BYTES, now = () => new Date() }) {
  const root = projectRoot(cwd)
  const risk = dataAtRisk(command, { cwd, root })
  if (!risk) return undefined
  const files = risk.files.length ? await ignoredPaths(root, risk.files) : []
  const confirmed = readStack(root).db
  const inEnv = risk.target.urls.length > 0 || databasesInEnv(root).length > 0
  // A tool that works on either: Postgres unless all that's here is SQLite. A volume may hold anything
  const postgres = risk.volumes || risk.postgres || (risk.any && Boolean(confirmed || inEnv || !sqliteFiles(root).length))
  if (!files.length && !postgres) return undefined
  const why = risk.volumes ? "database backups do not cover Docker volumes" : postgres ? notThatOne(risk.target, confirmed, root) : undefined
  const about = { kind: "before", session: String(sessionId), command: shownCommand(command), ...(ref && { checkpoint: ref }), ...(tree && { tree }) }
  const done = files.length || !why ? await keep({ root, files, db: postgres && !why ? confirmed : undefined, about, tools, maxBytes, now }) : { missing: [] }
  if (why) done.missing.push({ name: "the local database", why })
  return done
}

/** The snapshot that goes with a checkpoint an undo went back to: the first taken at it or after it */
export const dataFor = (cwd, checkpoint) => listData(cwd).filter((e) => e.kind === "before" && ((checkpoint.ref && e.checkpoint === checkpoint.ref) || Date.parse(e.at) >= Date.parse(checkpoint.at))).at(-1)

/**
 * The person puts data back (`kriya undo --data`). The present state is saved first, or nothing is changed.
 * @param {string} cwd
 * @param {number} [n] its number in the list, 1 the newest
 */
export async function restoreData(cwd, n = 1, { tools = runTool, maxBytes = MAX_BYTES, now = () => new Date() } = {}) {
  const root = projectRoot(cwd)
  const all = listData(root)
  if (!all.length) throw new DataError("No local data was saved for this project.")
  const entry = all[n - 1]
  if (!entry) throw new DataError(`There's no data snapshot ${n}; kriya undo --list shows them.`)
  const files = entry.items.filter((i) => i.engine === "sqlite")
  const dump = entry.items.find((i) => i.engine === "postgres")
  const db = dump && readStack(root).db
  if (dump && (!db || !isLocalDatabase(db) || partsOf(db).db !== dump.db || partsOf(db).port !== dump.port)) throw new DataError(`Nothing was changed: this snapshot is of ${dump.name}, which isn't the database confirmed for this project now (kriya stack use --db).`)
  for (const { name } of files) if (slashes(relative(root, canonicalPath(join(root, name)))) !== name) throw new DataError(`Nothing was changed: ${name} isn't inside this project.`)

  // Check every saved file before touching any live database.
  for (const item of entry.items) {
    const info = lstatSync(join(entry.folder, item.file), { throwIfNoEntry: false })
    if (!info?.isFile() || info.size !== item.bytes) throw new DataError(`Nothing was changed: ${item.name} couldn't be put back.`)
  }

  const here = files.filter((f) => existsSync(join(root, f.name))).map((f) => f.name)
  const present = here.length || db ? await keep({ root, files: here, db, about: { kind: "undo", command: `kriya undo --data (${entry.command})` }, tools, maxBytes, now }) : { missing: [] }
  if (present.missing.length) {
    const [{ name, why }] = present.missing
    const gone = /database "(.+)" does not exist/.exec(why)?.[1]
    throw new DataError(gone ? `Nothing was changed: the database ${gone} doesn't exist now. Create it (createdb ${gone}), then run this again.` : `Nothing was changed: the present ${name} couldn't be saved first, because ${why}.`)
  }
  const back = []
  for (const item of entry.items) {
    try {
      await putBack(root, item, join(entry.folder, item.file), db, tools)
      back.push(item.name)
    } catch (error) {
      throw new DataError(`${item.name} couldn't be put back: ${String(error?.message ?? error).split("\n")[0]}.${back.length ? ` ${back.join(", ")} was.` : ""} What was there before is kept (kriya undo --list).`)
    }
  }
  // The safety copy may have put the selected snapshot past the retention limit.
  if (present.entry) pruneData(new Date(present.entry.at))
  return { entry, back, kept: present.entry }
}

async function putBack(root, item, from, db, tools) {
  if (item.engine === "postgres") return restorePostgres(db, from, tools)
  const to = join(root, item.name)
  const there = existsSync(to)
  const whole = isSqlite(from)
  // Live SQLite databases may be open. Restore those in place, as before.
  const live = whole && there && isSqlite(to)
  mkdirSync(dirname(to), { recursive: true })
  if (!live) {
    for (const f of [`${to}-wal`, `${to}-shm`, `${to}-journal`]) rmSync(f, { force: true })
    if (whole && there) rmSync(to)
  }
  if (whole) await copySqlite(from, to)
  else writeAtomic(to, readFileSync(from))
  if (!there) chmodSync(to, item.mode)
}

/* ───────────────── in front of the shell ───────────────── */

/**
 * The tools/pre-execute hook, after the checkpoint: saves the data, or says there is no snapshot before anything runs.
 * In Ask the person decides about running without one; where nobody is asked, the call is refused with the reason.
 * @param {{ cwd: (exec: any) => Promise<string>, taken: (exec: any) => { ref?: string, tree?: string } | undefined, approval: () => any, agents: () => any, warn: (text: string) => void, saved?: (exec: any, entry: any) => void, save?: typeof saveData }} host
 */
export function dataGuard(host) {
  return async (exec, next) => {
    const command = exec.arguments?.command ?? exec.arguments?.text
    if (!/^(?:bash|pwsh|terminal_send)$/.test(exec.name) || !exec.agent || typeof command !== "string") return next()
    const args = JSON.stringify(exec.arguments)
    let cwd
    try {
      const folder = await host.cwd(exec)
      if (!folder) throw Error("missing folder")
      cwd = realpathSync(resolve(folder, exec.arguments.workdir ?? "."))
      if (!statSync(cwd).isDirectory()) throw Error("invalid folder")
    } catch (error) {
      host.warn(`the command's folder isn't known, so local data wasn't looked at: ${error?.message ?? error}`)
      return { kind: "deny", reason: "Cannot resolve the command folder. Nothing ran." }
    }
    const taken = host.taken(exec)
    const done = await (host.save ?? saveData)({ cwd, sessionId: String(exec.agent.id), command, ref: taken?.ref, tree: taken?.tree }).catch((error) => ({ unresolved: true, missing: [{ name: "local data", why: `saving it failed (${error?.message ?? error})` }] }))
    if (done?.entry) host.saved?.(exec, done.entry)
    if (!done?.missing.length) return next()
    const none = `No snapshot of ${done.missing.map((m) => `${m.name}: ${m.why}`).join("; ")}. kriya undo couldn't bring that data back.`
    const lead = topAgent(exec.agent, host.agents())
    const approval = host.approval()
    if (!done.unresolved && lead === exec.agent && approval?.effectivePolicy(lead.session) === "ask") {
      const scope = () => {
        const root = projectRoot(cwd)
        const risk = dataAtRisk(command, { cwd, root })
        return JSON.stringify([root, risk, readStack(root).db, databasesInEnv(root)])
      }
      const target = scope()
      const answer = await approval.request({ agent: exec.agent, toolName: exec.name, callId: exec.callId, reason: `${none}\nRun once in ${cwd} for the target above?\n${command}`, signal: exec.signal })
      let matches = false
      try {
        matches = args === JSON.stringify(exec.arguments) && cwd === realpathSync(resolve(await host.cwd(exec), exec.arguments.workdir ?? ".")) && target === scope()
      } catch {
        // A disappearing scope cannot be the one approved.
      }
      return matches && answer === "allowed-once" ? next() : { kind: "deny", reason: `${none} The person didn't approve running it without one, so nothing ran. Don't do it another way.` }
    }
    return { kind: "deny", reason: none + " Nothing ran. Arrange a snapshot or ask the person for one-time approval." }
  }
}
