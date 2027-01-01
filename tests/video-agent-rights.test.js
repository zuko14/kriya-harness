import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, writeFileSync, rmSync, realpathSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { addProject } from "../src/video-store.js"

const row = {
  sourceId: "A",
  originKind: "agency",
  creator: "Lee",
  event: "Final",
  place: "Rome",
  captureWindow: ["2020-01-01", "2020-01-02"],
  publicationDate: "2021-02-01",
  licenseRef: "L",
  termsDigest: "a".repeat(64),
  permittedUses: ["commercial"],
  territories: ["IT"],
  expires: "2099-01-01",
  credit: "Photo by Lee",
  releaseState: "cleared",
  canonicalPage: "https://user:password@example.org/photo?token=secret#tracking",
}
const scope = { variant: "ad", event: "Final", channel: "TV", territory: "IT", use: "commercial", realEvent: true }
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64")
async function setup(t) {
  const { videoRights } = await import("../src/video-rights.js")
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rights-")))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, "home")
  const p = addProject({ folder: join(root, "film"), create: true }, home)
  const file = "footage/a.png",
    path = join(p.folder, file)
  writeFileSync(path, png)
  const run = (action, b = {}) => videoRights({ action, project: p.id, ...b }, home)
  const ingest = (change = {}, selected = file) => run("import", { items: [{ ...row, ...change }], originals: { [change.sourceId ?? "A"]: selected } })
  const approve = (s = scope) => run("approve", { scope: s, ids: ["A"], reviewer: "Sam", confirm: true, review: run("search").items[0].review })
  const pack = (s = scope) => run("pack", { scope: s, ids: ["A"] })
  return { ingest, approve, pack, run, path, home, p }
}
test("V41-01 local search, capture vs publication, clean URL, variant credits and byte swap", async (t) => {
  const { ingest, approve, pack, run, path } = await setup(t)
  ingest()
  assert.equal(run("search", { query: { from: "2021-01-01" } }).items.length, 0)
  const [a] = run("search", { query: { event: "Final", place: "Rome", creator: "Lee", sourceId: "A", to: "2020-01-01" } }).items
  assert.equal(a.canonicalPage, "https://example.org/photo")
  assert.notEqual(pack().state, "pass")
  assert.equal(approve().state, "pass")
  assert.deepEqual(pack().credits, ["Photo by Lee"])
  for (const diff of [{ channel: "web" }, { territory: "US" }, { event: "Semi" }, { variant: "other" }])
    assert.notEqual(pack({ ...scope, ...diff }).state, "pass")
  writeFileSync(path, Buffer.concat([png, Buffer.from("changed")]))
  assert.equal(pack().state, "stale")
})
test("V41-01 conflicting terms block already approved bytes", async (t) => {
  const { ingest, approve, pack } = await setup(t)
  ingest()
  approve()
  ingest({ sourceId: "B", termsDigest: "b".repeat(64) })
  assert.equal(pack().state, "fail")
})
test("V41-01 page leads, generated, event, release, expiry, editorial and renewal", async (t) => {
  const { ingest, approve, pack, run } = await setup(t)
  ingest({}, null)
  assert.notEqual(approve().state, "pass")
  for (const diff of [
    { originKind: "generated" },
    { generated: true },
    { event: "Semi" },
    { releaseState: "" },
    { permittedUses: ["editorial"] },
    { expires: "2000-01-01" },
  ]) {
    ingest(diff)
    assert.notEqual(approve().state, "pass")
    assert.notEqual(pack().state, "pass")
  }
  run("import", { items: [row], originals: {} })
  assert.equal(approve().state, "pass")
  assert.equal(pack().state, "pass")
})
test("V41-01 links and traversal refused", async (t) => {
  const { ingest, path } = await setup(t)
  if (process.platform !== "win32") symlinkSync(path, path + ".png")
  for (const file of ["footage/a.png.png", "../a.png", "https://example.org/a.png"]) assert.throws(() => ingest({}, file))
})
test("V41-01 runs without Studio", async (t) => {
  const { home, p, ingest, approve } = await setup(t)
  ingest()
  assert.equal(approve().state, "pass")
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import {registerHooks, syncBuiltinESMExports} from "node:module"
    import fs from "node:fs"
    function guard(path) {
      if (String(path).split(String.fromCharCode(92)).join("/").split("/").includes("edit")) process.exit(88)
    }
    registerHooks({resolve(s,c,next){guard(s);const r=next(s,c);guard(r.url);return r}})
    for (const name of ["readFileSync","writeFileSync","openSync","renameSync","mkdirSync","rmSync","readdirSync","statSync","lstatSync"]) {
      const original=fs[name]
      fs[name]=(...args)=>{guard(args[0]);if(name==="renameSync")guard(args[1]);return original(...args)}
    }
    syncBuiltinESMExports()
    const {videoRoute}=await import("./plugins/video/index.js")
    const body=JSON.stringify({action:"rights.pack",project:${JSON.stringify(p.id)},scope:${JSON.stringify(scope)},ids:["A"]})
    const r=await videoRoute({home:${JSON.stringify(home)}}).page(new Request("http://local/",{method:"POST",headers:{"content-type":"application/json"},body}))
    if(r.status!==200 || (await r.json()).state!=="pass") process.exit(89)
  `,
    ],
    { encoding: "utf8" }
  )
  assert.equal(child.status, 0, child.stderr)
})
test("V41-01 the Video route reviews local evidence, removes only the record and never fetches", async (t) => {
  const { videoRoute } = await import("../plugins/video/index.js")
  const { home, p, path } = await setup(t)
  const { readFileSync } = await import("node:fs")
  const api = videoRoute({ home })
  const call = async (action, b = {}) => {
    const response = await api.page(
      new Request("http://local/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ project: p.id, action: "rights." + action, ...b }),
      })
    )
    assert.equal(response.status, 200)
    return response.json()
  }
  t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected network"))
  const {
    items: [item],
  } = await call("import", { items: [{ ...row, proof: "private document" }], originals: { A: "footage/a.png" } })
  assert.doesNotMatch(JSON.stringify(item), /password|secret|private document/)
  const fields = { ids: ["A"], scope, reviewer: "Ann", confirm: true, review: item.review }
  assert.equal((await call("approve", fields)).state, "pass")
  assert.equal((await call("pack", fields)).state, "pass")
  await call("delete", fields)
  assert.deepEqual((await call("search")).items, [])
  assert.deepEqual(readFileSync(path), png)
})

test("Audit V41-01 contradictory provenance for identical bytes withdraws approval", async (t) => {
  const { ingest, approve, pack } = await setup(t)
  ingest()
  assert.equal(approve().state, "pass")
  ingest({ sourceId: "B", creator: "Different photographer", licenseRef: "Different license" })
  assert.equal(pack().state, "fail")
})
