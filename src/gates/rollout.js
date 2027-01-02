import { randomUUID } from "node:crypto"
import { createRequire } from "node:module"
import { isDeepStrictEqual } from "node:util"
import { digest } from "../local-transaction.js"

// A fixture can supply SQL and expected data only. Never open a caller's connection,
// read an environment URL, invoke a process or fall back to the configured stack.
const instances = new Map()
const keys = ["confirmed", "synthetic", "engine", "baseSchema", "seed", "up", "down", "oldOps", "newOps", "invariants"]
function requireThat(ok, reason) {
  if (!ok) throw Error(reason)
}
function shape(value, allowed) {
  requireThat(value?.constructor === Object && Object.keys(value).every((k) => allowed.includes(k)), "Unsupported rollout input")
}
function validate(x) {
  shape(x, keys)
  requireThat(x.engine === "sqlite" && x.confirmed === true && x.synthetic === true, "Select a confirmed synthetic SQLite fixture")
  shape(x.invariants, ["table", "key", "columns"])
  const { table, key, columns } = x.invariants
  requireThat(
    Array.isArray(columns) &&
      columns.length >= 2 &&
      columns.includes(key) &&
      new Set(columns).size === columns.length &&
      [table, ...columns].every((n) => typeof n === "string" && /^[a-zA-Z][a-zA-Z0-9_]*$/.test(n)),
    "Declare key and preservation columns"
  )
  for (const ops of [x.oldOps, x.newOps]) {
    requireThat(
      Array.isArray(ops) && ops.length <= 100 && ops.some((o) => o.rows) && ops.some((o) => o.changes > 0),
      "Supply reads and writes for both clients"
    )
    for (const o of ops) {
      shape(o, ["sql", "rows", "changes"])
      requireThat(
        typeof o.sql === "string" &&
          !o.sql.trim().replace(/;$/, "").includes(";") &&
          (/^\s*SELECT\b/i.test(o.sql)
            ? Array.isArray(o.rows) && o.changes === undefined
            : /^\s*(UPDATE|DELETE|INSERT)\b/i.test(o.sql) && Number.isSafeInteger(o.changes) && o.rows === undefined),
        "One checked operation required"
      )
    }
  }
  requireThat(
    [x.baseSchema, x.up, x.seed, x.down ?? "none"].every((s) => typeof s === "string" && s.trim()),
    "Missing SQL"
  )
  requireThat(Buffer.byteLength(JSON.stringify(x)) <= 256 * 1024, "Fixture too large")
}
function sql(value, allowed) {
  // Deliberately narrow dialect. No comments, virtual tables, transaction control,
  // attached files, parameter substitution or recursive / generated workloads.
  requireThat(
    typeof value === "string" &&
      value.trim() &&
      !/[\0$@?]|--|\/\*|\b(pragma|attach|detach|vacuum|extension|virtual|trigger|recursive|with|join|cross|sqlite_\w+|load_extension|randomblob|zeroblob|printf|format)\b/i.test(
        value
      ),
    "Unsupported SQL"
  )
  const statements = value.split(";").filter((s) => s.trim())
  requireThat(statements.length && statements.every((s) => allowed.test(s.trim())), "Unsupported statement")
  return value
}
const migration = /^(CREATE TABLE|ALTER TABLE|DROP TABLE|UPDATE|DELETE FROM|INSERT INTO|CREATE (UNIQUE )?INDEX|DROP INDEX)\s/i
const client = /^(SELECT|UPDATE|INSERT INTO|DELETE FROM)\s/i
function exercise(db, ops, receipt) {
  for (const [index, op] of ops.entries()) {
    receipt.operation = index

    const stmt = db.prepare(sql(op.sql, client))
    if (op.rows) {
      stmt.setReturnArrays(true)
      let i = 0
      for (const row of stmt.iterate()) requireThat(isDeepStrictEqual(row, op.rows[i++]), "Client projection mismatch")
      requireThat(i === op.rows.length, "Client row count mismatch")
    } else requireThat(stmt.run().changes === op.changes, "Client write count mismatch")
  }
  delete receipt.operation
}
function projection(db, { table, key, columns }) {
  const schema = db.prepare('PRAGMA main.table_info("' + table + '")').all()
  requireThat(schema.filter((c) => c.pk > 0).length === 1, "Expected a single preservation key")
  const definition = columns.map((n) => {
    const c = schema.find((c) => c.name === n)
    requireThat(c && (n !== key || c.pk === 1), "Missing column or primary key")
    return [n, c.type, c.notnull, c.pk]
  })
  const rows = db.prepare("SELECT " + columns.map((n) => '"' + n + '"').join(",") + ' FROM "' + table + '" ORDER BY "' + key + '"').all()
  requireThat(
    rows.length >= 2 && rows.every((r) => r[key] != null) && new Set(rows.map((r) => r[key])).size === rows.length,
    "Seed distinct boundary keys"
  )
  return { definition, rows }
}
function compare(before, after) {
  requireThat(isDeepStrictEqual(before, after), "Key, nullability or projected value changed")
}
const { DatabaseSync, constants: c } = createRequire(import.meta.url)("node:sqlite")
export function rolloutIsolation() {
  const missing = ["setAuthorizer", "enableDefensive", "location"].filter(k => typeof DatabaseSync.prototype[k] !== "function")
  return missing.length
    ? { supported: false, code: "UNSUPPORTED_SQLITE_ISOLATION", reason: `Node ${process.versions.node} lacks SQLite ${missing.join(", ")}. Use a build with all isolation controls.` }
    : { supported: true }
}

export function rehearse(input) {
  const x = structuredClone(input)
  validate(x)
  const isolation = rolloutIsolation()
  if (!isolation.supported) throw Object.assign(Error(isolation.reason), isolation)
  requireThat(instances.size < 16, "Preview and close previous rehearsals first")
  const db = new DatabaseSync(":memory:", { allowExtension: false, enableDoubleQuotedStringLiterals: false })
  const instance = randomUUID()
  const receipt = {
    instance,
    baseSchemaHash: digest(x.baseSchema),
    upHash: digest(x.up),
    downHash: x.down == null ? null : digest(x.down),
    fixtureHash: digest(x),
    oldOps: x.oldOps,
    newOps: x.newOps,
    invariants: x.invariants,
    engineBuild: "sqlite-" + process.versions.sqlite,
    phase: "identity",
    state: "failed",
    reversibility: "unknown",
  }
  instances.set(instance, db)
  let role = "internal"
  try {
    db.enableDefensive(true)
    db.exec("PRAGMA temp_store=MEMORY; PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA max_page_count=4096")
    const databases = db.prepare("PRAGMA database_list").all()
    requireThat(
      db.location() === null &&
        databases.length === 1 &&
        databases[0].name === "main" &&
        databases[0].file === "" &&
        db.prepare("PRAGMA temp_store").get().temp_store === 2,
      "Unverified disposable identity"
    )
    const dml = [c.SQLITE_READ, c.SQLITE_SELECT, c.SQLITE_INSERT, c.SQLITE_UPDATE, c.SQLITE_DELETE]
    const ddl = [c.SQLITE_CREATE_TABLE, c.SQLITE_ALTER_TABLE, c.SQLITE_DROP_TABLE, c.SQLITE_CREATE_INDEX, c.SQLITE_DROP_INDEX, c.SQLITE_REINDEX]
    db.setAuthorizer((action, a, b) => {
      if (role === "internal") return c.SQLITE_OK
      if (dml.includes(action)) return c.SQLITE_OK
      if (role === "migration" && ddl.includes(action)) return c.SQLITE_OK
      if (
        action === c.SQLITE_FUNCTION &&
        [
          "length",
          "substr",
          "like",
          "count",
          "coalesce",
          "ifnull",
          "min",
          "max",
          "sum",
          "lower",
          "upper",
          ...(role === "migration"
            ? ["printf", "sqlite_rename_test", "sqlite_rename_quotefix", "sqlite_rename_column", "sqlite_rename_table", "sqlite_drop_column"]
            : []),
        ].includes(b)
      )
        return c.SQLITE_OK
      return c.SQLITE_DENY
    })
    function phase(name, permission, work) {
      receipt.phase = name
      role = permission
      const result = work()
      role = "internal"
      return result
    }
    const read = () => projection(db, x.invariants)
    phase("base", "migration", () => db.exec(sql(x.baseSchema, /^CREATE (TABLE|(UNIQUE )?INDEX)\s/i)))
    phase("seed", "client", () => db.exec(sql(x.seed, /^INSERT INTO\s/i)))
    const seeded = read()
    // Replay identical inserts against the same starting keys on each side of up.
    db.exec("SAVEPOINT baseline")
    phase("baseline", "client", () => exercise(db, x.oldOps, receipt))
    const before = read()
    db.exec("ROLLBACK TO baseline; RELEASE baseline")
    phase("up", "migration", () => db.exec(sql(x.up, migration)))
    // Repeat real writes first, retaining the pre-write projection so a writer
    // cannot conceal migration damage by restoring the expected value.
    receipt.phase = "repeat-old"
    let migrated
    try {
      migrated = read()
    } catch {
      /* Still exercise the deployed client on incompatible schemas. */
    }
    phase("repeat-old", "client", () => exercise(db, x.oldOps, receipt))
    compare(seeded, migrated)
    compare(before, read())
    phase("new", "client", () => exercise(db, x.newOps, receipt))
    const preservation = read()
    compare(before.definition, preservation.definition)
    // A successful new client must retain the seeded keys even when it adds rows.
    const keys = new Set(preservation.rows.map((r) => r[x.invariants.key]))
    requireThat(
      before.rows.every((r) => keys.has(r[x.invariants.key])),
      "New client lost a seeded key"
    )
    if (x.down != null) {
      phase("down", "migration", () => db.exec(sql(x.down, migration)))
      compare(preservation, read())
      receipt.reversibility = "preserved"
    }
    receipt.phase = "complete"
    receipt.state = "pass"
  } catch {
    receipt.quarantined = true
    receipt.reason = "Rehearsal failed during " + receipt.phase
  } finally {
    db.setAuthorizer?.(() => c.SQLITE_DENY)
  }
  return receipt
}
export function previewCleanup({ instance }) {
  requireThat(instances.has(instance), "Unknown disposable instance")
  return { instance, action: "Close only this private in-memory database", digest: digest(["close", instance]) }
}
export function cleanup(receipt, approval) {
  const preview = previewCleanup(receipt)
  requireThat(preview.digest === approval, "Preview cleanup first")
  instances.get(preview.instance).close()
  instances.delete(preview.instance)
}
