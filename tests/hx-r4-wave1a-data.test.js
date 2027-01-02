import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"

import { checkpoint, undo } from "../src/checkpoints.js"
import { DataError, dataAtRisk, dataFor, dataGuard, KEEP, KEEP_DAYS, listData, pruneData, restoreData, saveData } from "../src/data-undo.js"
import { safeRealpath } from "../src/skill-switches.js"
import { isLocalDatabase, useStack } from "../src/stack.js"
import { freshHome, privateFile, ROOT } from "./helpers.js"

// Harness 4.0 Wave 1A, H4-06: local data is saved before a command that destroys it, and only the person puts it
// back. SQLite is real here. Postgres runs against a scripted pair of tools everywhere, and against a real server of
// its own where this computer has one's programs (KRIYA_TEST_PG_BIN, or Debian's /usr/lib/postgresql).

const win = process.platform === "win32"
const git = (cwd, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { cwd, stdio: ["ignore", "pipe", "ignore"] }).toString().trim()

function project(files = {}) {
  freshHome()
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-data-")))
  git(dir, "init", "-q")
  for (const [name, body] of Object.entries({ ".gitignore": "*.db\n*.db-*\n.env\n.wrangler/\n", "app.js": "export const a = 1\n", ...files })) {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), body)
  }
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "start")
  return dir
}

/** An afternoon of hand-made rows */
function rows(path, n = 50) {
  mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT, blob BLOB)")
  const add = db.prepare("INSERT INTO notes (body, blob) VALUES (?, ?)")
  for (let i = 0; i < n; i++) add.run(`note ${i} é`, createHash("sha256").update(String(i)).digest())
  return db
}
const hashOf = (path) => {
  const db = new DatabaseSync(path)
  try {
    const all = db.prepare("SELECT * FROM notes ORDER BY id").all()
    return `${all.length}:${createHash("sha256").update(JSON.stringify(all.map((r) => [r.id, r.body, Buffer.from(r.blob).toString("hex")]))).digest("hex")}`
  } finally {
    db.close()
  }
}

/* ───────────── what counts as destroying data ───────────── */

test("H4-06a: resets, drops and deletions of local data are recognised, through package scripts, .sql files and cd too", () => {
  const dir = project({
    "package.json": JSON.stringify({ scripts: { "db:reset": "prisma migrate reset --force", fresh: "npm run db:reset && npm run seed", seed: "node seed.js", test: "node --test" } }),
    "wipe.sql": "begin;\ndrop table notes;\ncommit;\n",
    "read.sql": "select * from notes;\n",
  })
  rows(join(dir, "dev.db")).close()
  rows(join(dir, "data", "local.db")).close()
  const risk = (command) => dataAtRisk(command, { cwd: dir })
  const files = (command) => risk(command)?.files
  for (const command of ["rm dev.db", "rm -f ./dev.db ./dev.db-wal", "cd data && rm ../dev.db", 'unlink "dev.db"', "> dev.db", "truncate -s 0 dev.db", "cp seed.db dev.db", "mv other.db dev.db", 'sqlite3 dev.db "DROP TABLE notes"', "sqlite3 dev.db < wipe.sql", "cat wipe.sql | sqlite3 dev.db", "sqlite3 dev.db 'delete from notes'", 'sqlite3 dev.db ".restore old.db"', "Remove-Item .\\dev.db -Force"])
    assert.deepEqual(files(command), ["dev.db"], command)
  for (const command of ["rm -rf data", "rm -rf ./data/", "rm data/*.db"]) assert.deepEqual(files(command), ["data/local.db"], command)
  for (const command of ["git clean -fdx", "find . -name '*.db' -delete", "npm run db:reset", "npm run fresh", "npx prisma migrate reset --force", "pnpm exec prisma db push --force-reset", "make db-reset", "./scripts/reset-db.sh", "python manage.py flush --no-input", "bundle exec rails db:drop db:create", "php artisan migrate:fresh --seed", "npx knex migrate:rollback --all", "bash -c 'npx prisma migrate reset -f'", "FOO=1 npx drizzle-kit push --force", "alembic downgrade base", 'node -e "db.exec(\'DROP TABLE notes\')"', "npx wrangler d1 execute app --local --command 'DROP TABLE notes'"])
    assert.deepEqual(files(command)?.sort(), ["data/local.db", "dev.db"], command)
  for (const command of ["supabase db reset", "npx supabase db reset --local", "supabase stop --no-backup", "dropdb app", 'psql app -c "TRUNCATE notes"', "psql app -f wipe.sql", "psql app <<'SQL'\ndrop schema public cascade;\nSQL", "pg_restore --clean -d app x.dump", "docker compose down -v"]) {
    assert.equal(risk(command)?.postgres, true, command)
    assert.deepEqual(files(command), [], command)
  }
})

test("H4-06a: ordinary work is never mistaken for it", () => {
  const dir = project({ "wipe.sql": "drop table notes;", "read.sql": "select 1;", "package.json": JSON.stringify({ scripts: { test: "vitest run", build: "vite build", clean: "rm -rf dist", dev: "vite" } }) })
  rows(join(dir, "dev.db")).close()
  for (const command of [
    "npm test", "npm run build", "npm run clean", "npm run dev", "git status", "git commit -m 'supabase db reset is safe now'", 'git commit -m "fix: rm dev.db"', "grep -rn 'DROP TABLE' migrations", "rg 'delete from' src", "cat wipe.sql", "echo 'DROP TABLE x;' >> notes.md",
    "npx prisma migrate dev --name add_users", "npx prisma generate", "npx prisma studio", "supabase start", "supabase status", "supabase db reset --help", "supabase db diff", "supabase stop", "psql app -c 'select * from notes'", "psql app -f read.sql", "sqlite3 dev.db 'select count(*) from notes'", "sqlite3 dev.db .schema",
    "rm -rf node_modules dist", "rm notes.md", "cp dev.db backup.db", "mv dev.db old.db", "docker compose down", "docker compose up -d", "git clean -fd", "git clean -ndx", "git checkout .", "find . -name '*.db'", "python manage.py migrate", "rails db:migrate", "npx knex migrate:latest", "alembic upgrade head", "node --test tests/reset-db.test.js", "node -e 'console.log(1)'", "ls -la dev.db", "echo done > log.txt", "", "   ",
  ])
    assert.equal(dataAtRisk(command, { cwd: dir }), undefined, command)
})

/* ───────────── SQLite, for real ───────────── */

test("H4-06b: SQLite: rows inserted, the file deleted, kriya undo's data comes back row for row, and the present is kept first", async () => {
  const dir = project()
  const file = join(dir, "dev.db")
  // The app still has it open, with rows only in its write-ahead log
  const app = rows(file)
  const before = await checkpoint(dir, "s1", "before bash: reset")
  const done = await saveData({ cwd: dir, sessionId: "s1", command: "npm run db:reset && rm -f dev.db", ref: before.ref, tree: before.tree })
  assert.deepEqual(done.missing, [])
  assert.equal(done.entry.items[0].name, "dev.db")
  const original = hashOf(file)
  app.close()
  for (const f of ["dev.db", "dev.db-wal", "dev.db-shm"]) rmSync(join(dir, f), { force: true })
  const fresh = new DatabaseSync(file)
  fresh.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT, blob BLOB); INSERT INTO notes (body, blob) VALUES ('newer', x'00')")
  fresh.close()
  const newer = hashOf(file)
  assert.notEqual(newer, original)

  // Owner-only, outside the project, tied to the checkpoint
  const [entry] = listData(dir)
  assert.equal(entry.checkpoint, before.ref)
  assert.ok(!entry.folder.startsWith(dir))
  assert.ok(privateFile(join(entry.folder, entry.items[0].file)) && privateFile(join(entry.folder, "entry.json")))
  if (!win) assert.equal(statSync(entry.folder).mode & 0o777, 0o700)

  const back = await restoreData(dir)
  assert.equal(hashOf(file), original)
  // Restoring again goes back to what the first restore replaced
  assert.equal(back.kept.kind, "undo")
  assert.equal(listData(dir)[0].id, back.kept.id)
  await restoreData(dir, 1)
  assert.equal(hashOf(file), newer)
})

test("H4-06b: a dropped table comes back in a database another process still holds open", async () => {
  const dir = project()
  const file = join(dir, "dev.db")
  const app = rows(file)
  const original = hashOf(file)
  await saveData({ cwd: dir, sessionId: "s1", command: "sqlite3 dev.db 'DROP TABLE notes'" })
  app.exec("DROP TABLE notes")
  await restoreData(dir)
  assert.equal(app.prepare("SELECT count(*) AS n FROM notes").get().n, 50)
  app.close()
  assert.equal(hashOf(file), original)
})

test("H4-06b: an app that is writing for a moment is waited for; one that never stops is no snapshot", async () => {
  const dir = project()
  const app = rows(join(dir, "dev.db"), 1)
  app.exec("PRAGMA journal_mode=DELETE; BEGIN EXCLUSIVE")
  setTimeout(() => app.exec("COMMIT"), 300)
  assert.ok((await saveData({ cwd: dir, sessionId: "s1", command: "rm dev.db" })).entry)
  app.exec("BEGIN EXCLUSIVE")
  assert.match((await saveData({ cwd: dir, sessionId: "s1", command: "rm dev.db" })).missing[0].why, /another program is using it/)
  app.exec("COMMIT")
  app.close()
})

test("H4-06b: a file git keeps is the checkpoint's, not copied twice", async () => {
  const dir = project({ ".gitignore": "ignored.db\n" })
  rows(join(dir, "ignored.db")).close()
  rows(join(dir, "kept.sqlite")).close()
  const { entry } = await saveData({ cwd: dir, sessionId: "s1", command: "npx prisma migrate reset" })
  assert.deepEqual(entry.items.map((i) => i.name), ["ignored.db"])
  assert.equal(await saveData({ cwd: dir, sessionId: "s1", command: "rm kept.sqlite" }), undefined)
})

test("H4-06d: which snapshot belongs to the place an undo went back to", async () => {
  const dir = project()
  const file = join(dir, "dev.db")
  rows(file).close()
  const c1 = await checkpoint(dir, "s1", "before edit: app.js", () => new Date("2026-12-23T10:00:00Z"))
  writeFileSync(join(dir, "app.js"), "export const a = 2\n")
  const c2 = await checkpoint(dir, "s1", "before bash: reset", () => new Date("2026-12-23T10:01:00Z"))
  const first = (await saveData({ cwd: dir, sessionId: "s1", command: "rm dev.db", ref: c2.ref, tree: c2.tree, now: () => new Date("2026-12-23T10:01:01Z") })).entry
  writeFileSync(join(dir, "app.js"), "export const a = 3\n")
  const c3 = await checkpoint(dir, "s1", "before bash: reset", () => new Date("2026-12-23T10:02:00Z"))
  const second = (await saveData({ cwd: dir, sessionId: "s1", command: "rm dev.db", ref: c3.ref, tree: c3.tree, now: () => new Date("2026-12-23T10:02:01Z") })).entry
  assert.equal(dataFor(dir, c1).id, first.id)
  assert.equal(dataFor(dir, c2).id, first.id)
  assert.equal(dataFor(dir, c3).id, second.id)
  assert.equal(dataFor(dir, { at: "2026-12-23T11:00:00Z" }), undefined)
  // Undoing files never touches the data
  const before = hashOf(file)
  await undo(dir)
  assert.equal(hashOf(file), before)
})

/* ───────────── no snapshot is said, never pretended ───────────── */

test("H4-06c: a hosted database is never read, whatever the URL pretends", async () => {
  const dir = project()
  const calls = []
  const tools = async (...args) => (calls.push(args), { code: 0, stdout: "", stderr: "" })
  for (const url of ["postgres://localhost/app?host=db.example.com", "postgres://localhost/app?hostaddr=203.0.113.9", "postgres://localhost/app?host=%2Ftmp,db.example.com", "postgres:///app?service=prod", "postgres://127.0.0.1,db.example.com/app"]) {
    assert.equal(isLocalDatabase(url), false, url)
    assert.throws(() => useStack(dir, { db: url }), /on this computer/, url)
  }
  for (const url of ["postgres://localhost/app", "postgresql://a:b@127.0.0.1:54322/postgres", "postgres://[::1]:5432/app", "postgres:///app?host=/tmp", "postgres://localhost/app?sslmode=disable"]) assert.equal(isLocalDatabase(url), true, url)

  useStack(dir, { db: "postgres://dev@localhost:5432/app" })
  for (const command of ["supabase db reset --linked", "supabase db reset --db-url postgres://a:b@db.example.com/x", 'psql postgres://a:hunter22@db.example.com/x -c "drop table t"', "dropdb -h db.example.com app"]) {
    const said = await saveData({ cwd: dir, sessionId: "s1", command, tools })
    assert.equal(said.entry, undefined, command)
    assert.match(said.missing[0].why, /isn't on this computer/, command)
    assert.doesNotMatch(JSON.stringify(said), /hunter22/)
  }
  // The project's own .env sends the reset to a hosted database: the confirmed local one is beside the point
  writeFileSync(join(dir, ".env"), "DATABASE_URL=postgres://a:hunter22@db.example.com/x\n")
  const said = await saveData({ cwd: dir, sessionId: "s1", command: "npx prisma migrate reset", tools })
  assert.match(said.missing[0].why, /DATABASE_URL in \.env/)
  assert.doesNotMatch(JSON.stringify(said), /hunter22/)
  assert.deepEqual(calls, [])
  assert.deepEqual(listData(dir), [])
})

test("H4-06e: no confirmed database, another one, missing tools, too large: each says why, and leaves nothing behind", async () => {
  const dir = project()
  const why = async (command, options = {}) => (await saveData({ cwd: dir, sessionId: "s1", command, ...options })).missing[0].why
  assert.match(await why("supabase db reset"), /no local database is confirmed.*kriya stack use --db/)
  useStack(dir, { db: "postgres://postgres@127.0.0.1:5432/app" })
  assert.match(await why("supabase db reset"), /isn't the database you confirmed/)
  assert.match(await why("dropdb other"), /isn't the database you confirmed/)
  assert.match(await why("psql postgres://localhost:5433/app -c 'truncate t'"), /isn't the database you confirmed/)
  const absent = async () => ({ missing: true })
  assert.match(await why("dropdb app", { tools: absent }), /pg_dump isn't installed/)
  const refuses = async (tool) => (tool === "pg_dump" ? { code: 1, stdout: "", stderr: "pg_dump: error: aborting because of server version mismatch\npg_dump: detail: server version: 17" } : { code: 0, stdout: "x", stderr: "" })
  assert.match(await why("dropdb app", { tools: refuses }), /server version mismatch/)
  const huge = async (tool) => (tool === "pg_dump" ? { tooLarge: true } : { code: 0, stdout: "", stderr: "" })
  assert.match(await why("dropdb app", { tools: huge }), /larger than/)

  rows(join(dir, "dev.db")).close()
  assert.match(await why("rm dev.db", { maxBytes: 1000 }), /larger than/)
  writeFileSync(join(dir, "bad.db"), "SQLite format 3\0 but not really")
  assert.match(await why("rm bad.db"), /couldn't be read/)
  assert.deepEqual(listData(dir), [])
  const left = join(process.env.KRIYA_HOME, "data")
  assert.deepEqual(existsSync(left) ? readdirSync(left, { recursive: true }).filter((f) => /entry\.json|\.(db|dump)$/.test(String(f))) : [], [])
})

test("H4-06e: two databases at risk and one that can't be saved: the one is saved, the other is said", async () => {
  const dir = project()
  rows(join(dir, "small.db"), 1).close()
  rows(join(dir, "big.db"), 4000).close()
  const { entry, missing } = await saveData({ cwd: dir, sessionId: "s1", command: "rm *.db", maxBytes: 100_000 })
  assert.deepEqual(entry.items.map((i) => i.name), ["small.db"])
  assert.deepEqual(missing.map((m) => m.name), ["big.db"])
})

test("H4-06e: a restore that can't keep the present changes nothing", async () => {
  const dir = project()
  const file = join(dir, "dev.db")
  rows(file).close()
  await saveData({ cwd: dir, sessionId: "s1", command: "rm dev.db" })
  const db = new DatabaseSync(file)
  db.exec("INSERT INTO notes (body, blob) VALUES ('later', x'01')")
  db.close()
  const now = hashOf(file)
  await assert.rejects(restoreData(dir, 1, { maxBytes: 100 }), (e) => e instanceof DataError && /Nothing was changed/.test(e.message))
  assert.equal(hashOf(file), now)
  await assert.rejects(restoreData(dir, 9), /There's no data snapshot 9/)
})

test("H4-06g: snapshots are deleted on a schedule, in every project, and never more than KEEP", async () => {
  const dir = project()
  rows(join(dir, "dev.db"), 1).close()
  const day = 86_400_000
  const start = Date.now() - 2 * day
  for (let i = 0; i < KEEP + 3; i++) await saveData({ cwd: dir, sessionId: "s1", command: "rm dev.db", now: () => new Date(start + i * 1000) })
  assert.equal(listData(dir).length, KEEP)
  const folders = listData(dir).map((e) => e.folder)
  pruneData(new Date(start + (KEEP_DAYS + 1) * day))
  assert.deepEqual(listData(dir), [])
  assert.ok(folders.every((f) => !existsSync(f)))
  // A folder a crash left without its record goes too, once it is old
  const orphan = join(dirname(folders[0]), "half")
  mkdirSync(orphan)
  const old = new Date(Date.now() - (KEEP_DAYS + 1) * day)
  utimesSync(orphan, old, old)
  pruneData()
  assert.ok(!existsSync(orphan))
})

/* ───────────── the guard in front of the shell ───────────── */

test("H4-06f: no snapshot is said before the command runs; in Ask the person decides, elsewhere every attempt is denied", async () => {
  const dir = project()
  rows(join(dir, "dev.db")).close()
  const session = {}
  const agent = { id: "s1", session }
  const ran = []
  const call = (command, name = "bash") => ({ name, agent, callId: "c1", arguments: { command } })
  const guard = (policy, answer) => {
    const asked = []
    const approval = { effectivePolicy: () => policy, request: async (r) => (asked.push(r), answer) }
    const hook = dataGuard({ cwd: async () => dir, taken: () => undefined, approval: () => approval, agents: () => ({ get: () => undefined }), warn: (text) => assert.fail(text) })
    return { asked, go: (exec) => hook(exec, async () => (ran.push(exec.arguments.command), "ran")) }
  }
  // Saved: nothing is said and it runs
  const auto = guard("never")
  assert.equal(await auto.go(call("rm dev.db")), "ran")
  assert.equal(listData(dir).length, 1)
  // Not saved, in Auto: every attempt is refused
  const first = await auto.go(call("supabase db reset"))
  assert.equal(first.kind, "deny")
  assert.match(first.reason, /^No snapshot.*Nothing ran/s)
  assert.deepEqual(ran, ["rm dev.db"])
  assert.equal((await auto.go(call("supabase db reset"))).kind, "deny")
  // Not saved, in Ask: the person's decision, every time
  const ask = guard("ask", "allowed-once")
  assert.equal(await ask.go(call("supabase db reset")), "ran")
  assert.match(ask.asked[0].reason, /No snapshot.*supabase db reset/s)
  await ask.go(call("supabase db reset"))
  assert.equal(ask.asked.length, 2)
  const no = guard("ask", "denied")
  assert.equal((await no.go(call("supabase db reset"))).kind, "deny")
  // Ordinary commands and other tools pass untouched
  assert.equal(await no.go(call("npm test")), "ran")
  assert.equal(await no.go({ name: "read", agent, arguments: { file_path: "dev.db" } }), "ran")
  // A folder that can't be found cannot be checked
  const notes = []
  const broken = dataGuard({ cwd: async () => { throw new Error("no folder") }, taken: () => undefined, approval: () => undefined, agents: () => undefined, warn: (t) => notes.push(t) })
  assert.equal((await broken(call("supabase db reset"), assert.fail)).kind, "deny")
  assert.match(notes[0], /no folder/)
  // Saving that fails for a reason nobody thought of is no snapshot, said before the command runs
  const failing = dataGuard({ cwd: async () => dir, taken: () => undefined, approval: () => undefined, agents: () => undefined, warn: assert.fail, save: async () => { throw new Error("disk full") } })
  assert.match((await failing(call("rm dev.db"), async () => "ran")).reason, /No snapshot.*disk full/)
})

/* ───────────── the person's command ───────────── */

const cli = (cwd, args, env = {}) => spawnSync(process.execPath, [join(ROOT, "bin", "kriya.js"), ...args], { cwd, encoding: "utf8", env: { ...process.env, KRIYA_AGENT_SHELL: "", ...env } })

test("H4-06d: kriya undo offers the data, --data puts it back, and the agent's shell can't", async () => {
  const dir = project()
  const file = join(dir, "dev.db")
  rows(file).close()
  const original = hashOf(file)
  writeFileSync(join(dir, "app.js"), "export const a = 2\n")
  const c = await checkpoint(dir, "s1", "before bash: npm run db:reset")
  await saveData({ cwd: dir, sessionId: "s1", command: "npm run db:reset; rm dev.db", ref: c.ref, tree: c.tree })
  for (const f of readdirSync(dir).filter((f) => f.startsWith("dev.db"))) rmSync(join(dir, f))

  // The reset changed no file git sees: undo leaves the code alone and offers the data
  const offered = cli(dir, ["undo"])
  assert.equal(offered.status, 0, offered.stderr)
  assert.match(offered.stdout, /dev\.db/)
  assert.match(offered.stdout, /kriya undo --data 1/)
  assert.equal(readFileSync(join(dir, "app.js"), "utf8"), "export const a = 2\n")
  assert.ok(!existsSync(file))
  assert.match(cli(dir, ["undo", "--list"]).stdout, /data 1\..*dev\.db.*npm run db:reset/)

  const refused = cli(dir, ["undo", "--data"], { KRIYA_AGENT_SHELL: "1" })
  assert.notEqual(refused.status, 0)
  assert.match(refused.stderr, /yours alone/)
  assert.ok(!existsSync(file))

  const back = cli(dir, ["undo", "--data"])
  assert.equal(back.status, 0, back.stderr)
  assert.match(back.stdout, /Put back dev\.db/)
  assert.equal(hashOf(file), original)
  assert.equal(readFileSync(join(dir, "app.js"), "utf8"), "export const a = 2\n")
  // Once it's back, undo is about files again
  writeFileSync(join(dir, "app.js"), "export const a = 3\n")
  assert.match(cli(dir, ["undo"]).stdout, /Back to "before bash: npm run db:reset"/)
  assert.equal(cli(project(), ["undo", "--data"]).status, 1)
})

/* ───────────── Postgres ───────────── */

/** pg_dump, pg_restore and psql over a file: enough to prove what Kriya does around them, not what they do */
function scripted() {
  const server = { app: [[1, "a"], [2, "b"]] }
  const calls = []
  const tools = async (tool, args, { env, stdoutTo } = {}) => {
    calls.push({ tool, args, env })
    if (tool === "pg_dump") {
      if (!server.app) return { code: 1, stdout: "", stderr: 'pg_dump: error: database "app" does not exist' }
      writeFileSync(stdoutTo, JSON.stringify(server.app))
      return { code: 0, stdout: "", stderr: "" }
    }
    if (tool === "pg_restore" && args.includes("--list")) return { code: 0, stdout: "215; 1259 16385 TABLE public users postgres\n", stderr: "" }
    if (tool === "pg_restore") return writeFileSync(args.find((a) => a.startsWith("--file=")).slice(7), readFileSync(args.at(-1))), { code: 0, stdout: "", stderr: "" }
    if (args.some((a) => /rolsuper/.test(a))) return { code: 0, stdout: "t postgres\n", stderr: "" }
    server.app = JSON.parse(readFileSync(args.findLast((a) => a.startsWith("--file=")).slice(7), "utf8"))
    return { code: 0, stdout: "", stderr: "" }
  }
  return { server, calls, tools }
}

test("H4-06h: Postgres, scripted: rows, reset, undo, the same rows; the password never reaches an argument, nor PG* a surprise", async (t) => {
  const dir = project()
  useStack(dir, { db: "postgres://postgres:s3cret-pw@127.0.0.1:54322/app" })
  mkdirSync(join(dir, "supabase"))
  writeFileSync(join(dir, "supabase", "config.toml"), "[db]\nport = 54322\n")
  const { server, calls, tools } = scripted()
  process.env.PGHOSTADDR = "203.0.113.9"
  t.after(() => delete process.env.PGHOSTADDR)
  const { entry, missing } = await saveData({ cwd: dir, sessionId: "s1", command: "supabase db reset", tools })
  assert.deepEqual(missing, [])
  assert.ok(privateFile(join(entry.folder, entry.items[0].file)))
  server.app = []
  const back = await restoreData(dir, 1, { tools })
  assert.deepEqual(server.app, [[1, "a"], [2, "b"]])
  assert.deepEqual(back.kept.items.map((i) => i.engine), ["postgres"])
  await restoreData(dir, 1, { tools })
  assert.deepEqual(server.app, [])
  for (const { args, env } of calls) {
    assert.doesNotMatch(args.join(" "), /s3cret-pw/)
    assert.equal(env.PGPASSWORD, "s3cret-pw")
    assert.equal(env.PGHOSTADDR, undefined)
  }
  assert.doesNotMatch(readFileSync(join(entry.folder, "entry.json"), "utf8"), /s3cret-pw/)
  // The person confirmed another database since: this snapshot isn't its
  useStack(dir, { db: "postgres://postgres@127.0.0.1:5432/other" })
  await assert.rejects(restoreData(dir, 1, { tools }), /confirmed/)
})

test("H4-06h: a role that couldn't put everything back gets no snapshot, not a false promise", async () => {
  const dir = project()
  useStack(dir, { db: "postgres://postgres@127.0.0.1:5432/app" })
  const { tools } = scripted()
  const limited = async (tool, args, o) => {
    if (args.includes("--list")) return { code: 0, stdout: "215; 1259 16385 TABLE public users postgres\n216; 1259 16386 TABLE auth users supabase_auth_admin\n", stderr: "" }
    if (args.some((a) => /rolsuper/.test(a))) return { code: 0, stdout: "f postgres\n", stderr: "" }
    return tools(tool, args, o)
  }
  const { entry, missing } = await saveData({ cwd: dir, sessionId: "s1", command: "dropdb app", tools: limited })
  assert.equal(entry, undefined)
  assert.match(missing[0].why, /supabase_auth_admin/)
})

const BIN = [process.env.KRIYA_TEST_PG_BIN, ...(existsSync("/usr/lib/postgresql") ? readdirSync("/usr/lib/postgresql").map((v) => `/usr/lib/postgresql/${v}/bin`) : [])].find((d) => d && ["initdb", "pg_ctl", "pg_dump", "pg_restore", "psql"].every((f) => existsSync(join(d, f))))

test("H4-06h: Postgres, a real server of the test's own: rows, a reset with a new table on top, undo, the same row hashes", { skip: !BIN && "no Postgres programs here (KRIYA_TEST_PG_BIN)", timeout: 120_000 }, async (t) => {
  const dir = project()
  const data = mkdtempSync(join(tmpdir(), "kriya-pg-"))
  const port = await new Promise((done) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address()
      s.close(() => done(port))
    })
  })
  const path = process.env.PATH
  process.env.PATH = `${BIN}:${path}`
  t.after(() => (process.env.PATH = path))
  const run = (tool, ...args) => execFileSync(join(BIN, tool), args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
  run("initdb", "-D", data, "-U", "postgres", "-A", "trust", "--no-sync")
  execFileSync(join(BIN, "pg_ctl"), ["-D", data, "-o", `-p ${port} -c listen_addresses=127.0.0.1 -c unix_socket_directories=''`, "-l", join(data, "log"), "-w", "start"], { stdio: "ignore" })
  t.after(() => execFileSync(join(BIN, "pg_ctl"), ["-D", data, "-m", "immediate", "stop"], { stdio: "ignore" }))
  const url = `postgresql://postgres@127.0.0.1:${port}/app`
  const sql = (text) => run("psql", "-X", "-At", "-v", "ON_ERROR_STOP=1", "-c", text, url)
  run("createdb", "-h", "127.0.0.1", "-p", String(port), "-U", "postgres", "app")
  sql("create schema extra; create type mood as enum ('ok','bad'); create table users (id serial primary key, name text not null, m mood, at timestamptz default now()); create table extra.notes (id int primary key, uid int references users(id)); insert into users (name, m) select 'user ' || g, 'ok' from generate_series(1, 500) g; insert into extra.notes select g, g from generate_series(1, 500) g; create view named as select name from users")
  const hash = () => sql("select md5(string_agg(u::text, '|' order by id)) from users u; select md5(string_agg(n::text, '|' order by id)) from extra.notes n; select last_value from users_id_seq")
  const original = hash()

  useStack(dir, { db: url })
  const { entry, missing } = await saveData({ cwd: dir, sessionId: "s1", command: `psql ${url} -c "drop schema extra cascade"` })
  assert.deepEqual(missing, [])
  assert.ok(entry.items[0].bytes > 0)
  sql("drop schema extra cascade; truncate users restart identity cascade; create table posts (uid int references users(id)); insert into users (name) values ('fresh')")
  await restoreData(dir)
  assert.equal(hash(), original)
  assert.equal(sql("select count(*) from pg_class where relname = 'posts'").trim(), "0")
  // And the state it replaced is one more restore away
  await restoreData(dir, 1)
  assert.equal(sql("select name from users").trim(), "fresh")
  assert.equal(sql("select count(*) from pg_class where relname = 'posts'").trim(), "1")
  // A restore that fails changes nothing: here another session holds the table
  const before = sql("select md5(string_agg(u::text, '|')) from users u")
  const [newest] = listData(dir)
  writeFileSync(join(newest.folder, newest.items[0].file), "not a dump")
  await assert.rejects(restoreData(dir, 1), DataError)
  assert.equal(sql("select md5(string_agg(u::text, '|')) from users u"), before)
})

test("temporary directory changes are harmless until a command can alter data", t => {
  const cwd = project()
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  rows(join(cwd, "dev.db")).close()
  for (const command of ["cd /tmp && mkdir -p scratch", "mkdir -p .tmp-tsc-check && cd .tmp-tsc-check", 'd=$(mktemp -d); cd "$d"', 'pushd "$d"; pwd', "set-location /tmp; ls"])
    assert.equal(dataAtRisk(command, { cwd }), undefined, command)
  assert.deepEqual(dataAtRisk('sqlite3 dev.db "DELETE FROM notes"', { cwd }).files, ["dev.db"])
  for (const command of ['cd "$d"; rm dev.db', "cd /tmp && rm away.db", "rm ../away.db", 'cd "$d"; echo x > dev.db'])
    assert.throws(() => dataAtRisk(command, { cwd }), DataError, command)
})

test("temp copies resolve their destination and unresolved removals stay conservative around SQLite", t => {
  const cwd = project()
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const copy = "cd /tmp && mkdir -p tsctest-k && cp tsconfig.json tsctest-k"
  const remove = 'd=$(mktemp -d); cd "$d"; rm -rf foo'
  assert.equal(dataAtRisk(copy, { cwd }), undefined)
  assert.equal(dataAtRisk(remove, { cwd }), undefined)
  for (const command of [remove.replace("foo", "dev.db"), remove.replace("foo", "../foo"), 'cd "$d"; rm dev.db', 'cd "$d"; rm dev.db-wal', "cd /tmp && cp seed away.db", "cd /tmp && rm away.db", 'cd "$d"; sqlite3 dev.db "DROP TABLE notes"'])
    assert.throws(() => dataAtRisk(command, { cwd }), DataError, command)
  rows(join(cwd, "dev.db")).close()
  assert.equal(dataAtRisk(copy, { cwd }), undefined)
  assert.throws(() => dataAtRisk(remove, { cwd }), DataError)
  for (const command of ["rm dev.db", "echo x > dev.db", 'sqlite3 dev.db "DROP TABLE notes"', `cd /tmp && cp seed "${join(cwd, "dev.db").replaceAll("\\", "/")}"`])
    assert.deepEqual(dataAtRisk(command, { cwd }).files, ["dev.db"], command)
})
