import { execFile } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

import { hostedDatabase, isLocalDatabase, readStack } from "../stack.js"

// Harness 2.0 W4: G-STACK (Kriya-Tavi docs/kriya-harness/upgrade_2.0/GATES.md
// §3, WD-05). The migrations this work added or changed really apply to the
// person's local database, and every tenant table they create has row-level
// security with a policy. All of it runs inside one transaction that is
// always rolled back (Postgres DDL is transactional), so the database is left
// exactly as it was. Only a database the person confirmed with `kriya stack
// use --db`, only on this computer, and never while the project's own env
// files point at a hosted one.

export const MIGRATION = /(^|\/)(supabase\/migrations|migrations|db\/migrations|database\/migrations)\/[^/]+\.sql$|(^|\/)prisma\/migrations\/[^/]+\/migration\.sql$/
export const CONTRACT_SCHEMA = ".kriya/contracts/schema.sql"
const PSQL_MS = 5 * 60_000
const DOWN = /\.down\.sql$/
const CONCURRENT = /\b(index)\s+concurrently\b/gi
const NO_TRANSACTION = /cannot run inside a transaction block|cannot be executed inside a transaction|ALTER TYPE \.\.\. ADD cannot run inside a transaction block/i

const psql = (args, input) =>
  new Promise((done) => {
    const child = execFile("psql", args, { timeout: PSQL_MS, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, PGCONNECT_TIMEOUT: "10" } }, (error, stdout, stderr) =>
      done({ code: error ? (typeof error.code === "number" ? error.code : 127) : 0, missing: error?.code === "ENOENT", stdout: String(stdout), stderr: String(stderr) })
    )
    if (input !== undefined) child.stdin.end(input)
  })

/** Tables a migration creates, schema-qualified (public by default) */
export function createdTables(sql) {
  return [...sql.matchAll(/\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?((?:"?[\w]+"?\.)?"?[\w]+"?)/gi)].map((m) => {
    const name = m[1].replace(/"/g, "")
    return name.includes(".") ? name : `public.${name}`
  })
}

/** True when SQL controls transactions itself or holds psql meta-commands (outside comments and dollar-quoted bodies). */
export function ownsTransaction(sql) {
  const plain = sql
    .replace(/\$(\w*)\$[\s\S]*?\$\1\$/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/--[^\n]*/g, "")
  return /(^|;)\s*(begin|start\s+transaction|commit|end|rollback|savepoint|release)\b/im.test(plain) || /^\s*\\/m.test(plain)
}

// psql reads \n, \t and the like inside quotes too, so a Windows path's backslashes are doubled
const quote = (path) => `'${path.replace(/\\/g, "\\\\").replace(/'/g, "''")}'`

/** The migrations to apply, in order; an undo script isn't one of them. */
export const stackFiles = (changed) => changed.filter((rel) => (MIGRATION.test(rel) && !DOWN.test(rel)) || rel === CONTRACT_SCHEMA).sort()

/** A migration's undo script, beside it (golang-migrate, dbmate) or in supabase/rollback; undefined without one. */
export function downFile(root, rel) {
  const base = rel.replace(/(\.up)?\.sql$/, ".down.sql")
  return [base, join("supabase", "rollback", basename(base))].find((d) => existsSync(join(root, d)))
}

/** The script psql runs: every file in one transaction, the RLS facts between markers, `after` (undo, then again), then ROLLBACK. Pure, for tests. */
export function stackScript(files, tables, after = []) {
  const list = tables.map((t) => `'${t.replace(/'/g, "''")}'`).join(", ")
  return [
    "\\set ON_ERROR_STOP 1",
    "\\pset format unaligned",
    "\\pset tuples_only on",
    "BEGIN;",
    ...files.map((f) => `\\i ${quote(f)}`),
    "\\echo KRIYA-RLS-BEGIN",
    ...(tables.length
      ? [
          `SELECT n.nspname || '.' || c.relname || '|' || c.relrowsecurity::text || '|' || (SELECT count(*) FROM pg_policies p WHERE p.schemaname = n.nspname AND p.tablename = c.relname)::text FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('r', 'p') AND n.nspname || '.' || c.relname IN (${list});`,
        ]
      : []),
    "\\echo KRIYA-RLS-END",
    ...(after.length ? ["\\echo KRIYA-DOWN", ...after.map((f) => `\\i ${quote(f)}`)] : []),
    "ROLLBACK;",
    "",
  ].join("\n")
}

/**
 * G-STACK for one verify.
 * @param {{ root: string, changed: string[], tenantTables: (name: string) => boolean, run?: typeof psql }} input
 */
export async function stackGate({ root, changed, tenantTables, run = psql }) {
  const id = "G-STACK"
  const files = stackFiles(changed)
  if (!files.length) return { id, status: "pass", note: "no migration in this work" }
  const removed = files.filter(rel => !existsSync(join(root, rel)))
  if (removed.length) return { id, status: "not_checked", reason: "Migration deleted or renamed: " + removed.join(", ") }
  const { db } = readStack(root)
  if (!db) return { id, status: "not_checked", optional: true, reason: "no local database is confirmed for this project (kriya stack use --db postgresql://…@127.0.0.1:<port>/<db>)" }
  if (!isLocalDatabase(db)) return { id, status: "not_checked", reason: "the confirmed database isn't on this computer; confirm a local one" }
  const hosted = hostedDatabase(root)
  if (hosted) return { id, status: "not_checked", reason: `${hosted.variable} in ${hosted.file} points off this computer, so no migration is run from this project` }
  const version = await run(["--version"])
  if (version.missing) return { id, status: "not_checked", optional: true, reason: "psql isn't installed" }
  const texts = files.map((rel) => [rel, readFileSync(join(root, rel), "utf8")])
  // A file that ends or starts transactions itself, or runs psql meta-commands (\\connect, \\i …),
  // could commit inside ours and keep changes in the person's database: it isn't run
  const own = texts.find(([, text]) => ownsTransaction(text))
  if (own) return { id, status: "not_checked", reason: `${own[0]} manages its own transaction or uses psql commands, so it isn't applied here (nothing may be kept in your database)` }
  const tables = [...new Set(texts.flatMap(([, text]) => createdTables(text)))]
  // The newest migrations that have an undo script, newest first; undoing past one without a script would prove nothing
  const undo = []
  for (const rel of files.toReversed()) {
    const down = downFile(root, rel)
    if (!down || ownsTransaction(readFileSync(join(root, down), "utf8"))) break
    undo.push([rel, down])
  }
  const dir = mkdtempSync(join(tmpdir(), "kriya-stack-"))
  try {
    const script = join(dir, "gate.sql")
    // CONCURRENTLY is right in production and refused inside a transaction: only then a copy without the word is tried
    const copies = new Map()
    const tried = (rel) => {
      const sql = readFileSync(join(root, rel), "utf8")
      if (sql.search(CONCURRENT) === -1) return join(root, rel)
      if (!copies.has(rel)) {
        copies.set(rel, join(dir, `${copies.size}-${basename(rel)}`))
        writeFileSync(copies.get(rel), sql.replace(/--[^\n]*|\b(index)\s+concurrently\b/gi, (m, word) => word ?? m), { mode: 0o600 })
      }
      return copies.get(rel)
    }
    const again = [...undo.map(([, down]) => tried(down)), ...undo.map(([rel]) => tried(rel)).reverse()]
    writeFileSync(script, stackScript(files.map(tried), tables, again), { mode: 0o600 })
    const out = await run([db, "-X", "-q", "-v", "ON_ERROR_STOP=1", "-f", script])
    if (out.code !== 0) {
      const error = (out.stderr || out.stdout).replace(/postgres(ql)?:\/\/[^\s]+/g, "<database>").trim().slice(-1500)
      if (NO_TRANSACTION.test(error)) return { id, status: "not_checked", reason: "a migration can't run inside a transaction (e.g. CREATE INDEX CONCURRENTLY), so it isn't tried here" }
      if (/could not connect|connection refused|timeout expired|no such file or directory/i.test(error)) return { id, status: "not_checked", reason: "the local database doesn't answer; start it, or confirm another with kriya stack use --db" }
      if (/^KRIYA-DOWN$/m.test(out.stdout)) return { id, status: "fail", kind: "gate", excerpt: `G-STACK: the migrations apply, but their down files don't undo and apply again (rolled back, nothing kept):\n${error}` }
      return { id, status: "fail", kind: "gate", excerpt: `G-STACK: the migrations don't apply to the local database (rolled back, nothing kept):\n${error}` }
    }
    const lines = out.stdout.replace(/\r\n/g, "\n").split("\n")
    const begin = lines.indexOf("KRIYA-RLS-BEGIN")
    const end = lines.indexOf("KRIYA-RLS-END")
    const rows = lines.slice(begin + 1, end).filter(Boolean).map(line => line.split("|"))
    if (begin < 0 || end <= begin || begin !== lines.lastIndexOf("KRIYA-RLS-BEGIN") || end !== lines.lastIndexOf("KRIYA-RLS-END") ||
        rows.length !== tables.length || tables.some(table => !rows.some(([name]) => name === table)) ||
        rows.some(row => row.length !== 3 || !/^(true|false)$/.test(row[1]) || !/^\d+$/.test(row[2])))
      return { id, status: "not_checked", reason: "Incomplete migration table or RLS evidence" }
    const missing = rows.filter(([name, rls, policies]) => tenantTables(name) && (rls !== "true" || Number(policies) === 0)).map(([name, rls, policies]) => `${name}: ${rls !== "true" ? "row-level security is off" : "no policy"}${rls === "true" && Number(policies) === 0 ? " (every query is refused)" : ""}`)
    if (missing.length) return { id, status: "fail", kind: "gate", excerpt: `G-STACK: tenant tables without row-level security and a policy (checked on the local database, rolled back):\n${missing.map((m) => `- ${m}`).join("\n")}` }
    return { id, status: "pass", note: `${files.length} migration file(s) applied and rolled back; ${rows.length} table(s) checked${again.length ? `; ${undo.length} undone and applied again` : ""}` }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
