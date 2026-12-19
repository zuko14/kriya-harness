import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { deleteSession, sessionFolders } from "../plugins/sessions/index.js"

function store() {
  const root = mkdtempSync(join(tmpdir(), "kriya-sessions-"))
  for (const id of ["session-a", "session-child", "session-other"]) {
    mkdirSync(join(root, "--proj--", id), { recursive: true })
    writeFileSync(join(root, "--proj--", id, "log"), "x")
  }
  return root
}
const list = async () => [
  { header: { id: "session-a" } },
  { header: { id: "session-child", origin: "subagent", parentSession: "session-a" } },
  { header: { id: "session-other" } },
]

test("DS-01: deleting removes the session and its subagents, nothing else, in order", async () => {
  const root = store()
  const steps = []
  const done = await deleteSession("session-a", {
    root,
    list,
    archive: async () => steps.push("archive"),
    forget: async () => steps.push("forget"),
    unarchive: async () => steps.push(existsSync(join(root, "--proj--", "session-a")) ? "too early" : "unarchive"),
  })
  assert.deepEqual(done, { deleted: 2 })
  assert.deepEqual(steps, ["archive", "forget", "unarchive"])
  assert.equal(sessionFolders("session-child", root).length, 0)
  assert.equal(sessionFolders("session-other", root).length, 1)
})

test("DS-02: an unknown or path-like id deletes nothing", async () => {
  const root = store()
  const host = { root, list, archive: async () => assert.fail(), unarchive: async () => assert.fail() }
  await assert.rejects(deleteSession("../x", host), RangeError)
  await assert.rejects(deleteSession("missing", host), RangeError)
  assert.equal(sessionFolders("session-a", root).length, 1)
})

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

test("DS-03 (HXR-60): concurrent deletes for the same session ID coalesce cleanly without double archive/rmSync or HTTP 400 race", async () => {
  const root = store()
  const inArchive = deferred()
  const releaseArchive = deferred()
  const counts = { list: 0, archive: 0, forget: 0, unarchive: 0 }
  const host = {
    root,
    list: async () => {
      counts.list++
      return list()
    },
    archive: async () => {
      counts.archive++
      inArchive.resolve()
      await releaseArchive.promise
    },
    forget: async () => {
      counts.forget++
    },
    unarchive: async () => {
      counts.unarchive++
    },
  }
  const first = deleteSession("session-a", host)
  await inArchive.promise
  const second = deleteSession("session-a", host)
  releaseArchive.resolve()
  const [r1, r2] = await Promise.all([first, second])
  assert.deepEqual(r1, { deleted: 2 })
  assert.deepEqual(r2, { deleted: 2 })
  assert.deepEqual(counts, { list: 1, archive: 1, forget: 1, unarchive: 1 })
  assert.equal(sessionFolders("session-a", root).length, 0)
  assert.equal(sessionFolders("session-child", root).length, 0)
  assert.equal(sessionFolders("session-other", root).length, 1)
})

test("DS-04 (HXR-60): an error clears the in-flight entry in finally so a subsequent retry succeeds", async () => {
  const root = store()
  const inArchive = deferred()
  const releaseFail = deferred()
  let attempts = 0
  const host = {
    root,
    list,
    archive: async () => {
      attempts++
      if (attempts === 1) {
        inArchive.resolve()
        await releaseFail.promise
        throw new Error("archive boom")
      }
    },
    unarchive: async () => {},
  }
  const first = deleteSession("session-a", host)
  await inArchive.promise
  const second = deleteSession("session-a", host)
  releaseFail.resolve()
  await assert.rejects(first, /archive boom/)
  await assert.rejects(second, /archive boom/)
  assert.equal(sessionFolders("session-a", root).length, 1)
  const retry = await deleteSession("session-a", host)
  assert.deepEqual(retry, { deleted: 2 })
  assert.equal(attempts, 2)
  assert.equal(sessionFolders("session-a", root).length, 0)
})

test("DS-05 (HXR-60): validation errors for invalid, unknown, and diskless sessions stay verbatim", async () => {
  const root = store()
  const listWithEmpty = async () => [...(await list()), { header: { id: "session-empty" } }]
  const host = { root, list: listWithEmpty, archive: async () => assert.fail(), unarchive: async () => assert.fail() }
  await assert.rejects(deleteSession("../x", host), (err) => err instanceof RangeError && err.message === "Which session?")
  await assert.rejects(deleteSession("missing", host), (err) => err instanceof RangeError && err.message === "That session isn't known here.")
  await assert.rejects(deleteSession("session-empty", host), (err) => err instanceof RangeError && err.message === "This session has no history on disk yet.")
})

test("DS-06 (HXR-60): distinct session IDs delete independently without blocking each other", async () => {
  const root = store()
  const entered = { "session-a": deferred(), "session-other": deferred() }
  const release = { "session-a": deferred(), "session-other": deferred() }
  const host = {
    root,
    list,
    archive: async (id) => {
      entered[id].resolve()
      await release[id].promise
    },
    unarchive: async () => {},
  }
  const pA = deleteSession("session-a", host)
  const pOther = deleteSession("session-other", host)
  // Both must reach archive before either release barrier is resolved
  await Promise.all([entered["session-a"].promise, entered["session-other"].promise])
  release["session-other"].resolve()
  assert.deepEqual(await pOther, { deleted: 1 })
  assert.equal(sessionFolders("session-other", root).length, 0)
  assert.equal(sessionFolders("session-a", root).length, 1)
  release["session-a"].resolve()
  assert.deepEqual(await pA, { deleted: 2 })
  assert.equal(sessionFolders("session-a", root).length, 0)
})
