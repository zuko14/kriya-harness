import assert from "node:assert/strict"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"

import { freshHome } from "./helpers.js"
import { safeRealpath } from "../src/skill-switches.js"
import { hostedTargets, readStack, shownStack, stackFile, stackState, useStack } from "../src/stack.js"
import { toolchainText } from "../src/toolchain.js"

const roots = []
const folder = (files = {}) => {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-stack-")))
  roots.push(dir)
  mkdirSync(join(dir, ".git"))
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
  return dir
}
after(() => roots.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
process.env.KRIYA_HOME = freshHome()
const server = (of) => ({ clusterServer: () => of })

test("HX1B-STACK-01: services, a cluster, data and artifact folders and a device are kept beside the app and database", async () => {
  const dir = folder()
  mkdirSync(join(dir, "data"))
  mkdirSync(join(dir, "runs"))
  useStack(dir, { app: "localhost:3000" })
  const e = useStack(dir, { services: ["redis=redis://127.0.0.1:6379", "registry=http://localhost:5001", "s3=http://[::1]:9000"], cluster: "kind-dev", data: "data", artifacts: "runs", device: "iPhone 17 Pro" }, undefined, server("https://127.0.0.1:52013"))
  assert.equal(e.app, "http://localhost:3000/", "what was confirmed before stays")
  const s = readStack(dir)
  assert.deepEqual(Object.keys(s.services), ["redis", "registry", "s3"])
  assert.deepEqual([s.cluster, s.device], ["kind-dev", "iPhone 17 Pro"])
  assert.deepEqual([s.data, s.artifacts], [join(dir, "data"), join(dir, "runs")])
  if (process.platform !== "win32") assert.equal(statSync(stackFile()).mode & 0o777, 0o600)
  assert.ok(!stackFile().startsWith(dir), "outside the project, where the agent can't change it")
})

test("HX1B-STACK-02: nothing off this computer can be confirmed", async () => {
  const dir = folder()
  for (const url of ["redis://cache.acme.dev:6379", "http://192.168.1.4:9000", "http://10.0.0.2", "http://169.254.169.254/latest", "https://localhost.acme.dev", "http://127.0.0.1.nip.io", "file:///etc", "ssh://localhost", "not a url", "http://0.0.0.0:80"]) assert.throws(() => useStack(dir, { services: [`x=${url}`] }), /on this computer|--service/, url)
  for (const bad of ["=http://localhost:1", "Bad Name=http://localhost:1", "nourl"]) assert.throws(() => useStack(dir, { services: [bad] }), /--service/, bad)
  for (const at of ["https://35.1.2.3", "https://api.prod.acme.dev:6443", undefined, "nonsense"]) assert.throws(() => useStack(dir, { cluster: "prod" }, undefined, server(at)), /cluster/, String(at))
  useStack(dir, { cluster: "docker-desktop" }, undefined, server("https://kubernetes.docker.internal:6443"))
  for (const device of ["192.168.1.7:5555", "phone.acme.dev:5555", "a\nb", "x; rm -rf /"]) assert.throws(() => useStack(dir, { device }), /--device/, device)
  for (const device of ["emulator-5554", "localhost:5555", "Pixel_9_API_36", "iPad Pro (13-inch)"]) useStack(dir, { device })
  assert.deepEqual(Object.keys(readStack(dir)).sort(), ["cluster", "confirmedAt", "device"], "a refused value leaves nothing behind")
})

test("HX1B-STACK-03: a data folder must be a real, ordinary folder: not the disk, home, Kriya's own, keys or a network share", () => {
  const dir = folder({ "file.csv": "a\n" })
  for (const data of ["missing", "file.csv", "/", homedir(), process.env.KRIYA_HOME, join(homedir(), ".ssh"), "s3://bucket/x", "\\\\server\\share"]) assert.throws(() => useStack(dir, { data }), /--data/, data)
  const other = folder()
  assert.equal(useStack(dir, { data: other }).data, other)
})

test("HX1B-STACK-04: a store in the project's env files that points elsewhere is named, never its address; local and compose ones aren't", () => {
  const dir = folder({
    ".env": 'CACHE_URL="rediss://default:pw@eu1.upstash.io:6379"\nMONGO=mongodb+srv://u:p@cluster0.abc.mongodb.net/x\nDATABASE_URL=postgresql://app:pw@db.acme.dev/live\nAPP_URL=https://acme.dev\n',
    ".env.local": "REDIS_URL=redis://127.0.0.1:6379\nMYSQL_URL=mysql://root@db:3306/x\nAMQP_URL=amqp://host.docker.internal\n# OLD=redis://old.acme.dev\n",
  })
  const found = hostedTargets(dir)
  assert.deepEqual(found, [{ variable: "CACHE_URL", file: ".env" }, { variable: "MONGO", file: ".env" }, { variable: "DATABASE_URL", file: ".env" }])
  const text = toolchainText({ domains: ["backend"], tools: {}, packages: {}, stack: {}, hosted: found })
  assert.match(text, /CACHE_URL, MONGO, DATABASE_URL in \.env point off this computer: never run migrations, seeds or tests against them/)
  assert.doesNotMatch(text, /upstash|acme|:pw/)
})

test("HX1B-STACK-05: what is shown has no password, and says what answers now", async () => {
  const dir = folder()
  const live = createServer().listen(0, "127.0.0.1")
  await new Promise((r) => live.once("listening", r))
  const { port } = live.address()
  useStack(dir, { app: `http://127.0.0.1:${port}`, services: [`queue=amqp://guest:hunter2@127.0.0.1:${port}`, "gone=http://127.0.0.1:9"], db: "postgresql://postgres:s3cret@127.0.0.1:9/app" })
  const state = await stackState(readStack(dir), { timeoutMs: 500 })
  assert.deepEqual(state, { app: true, db: false, "service queue": true, "service gone": false })
  const lines = shownStack(readStack(dir), state).join("\n")
  assert.match(lines, /^App: http:\/\/127\.0\.0\.1:\d+\/ \(answering\)$/m)
  assert.match(lines, /^queue: amqp:\/\/guest:\*\*\*\*@127\.0\.0\.1:\d+ \(answering\)$/m)
  assert.match(lines, /^gone: http:\/\/127\.0\.0\.1:9\/? \(not answering now\)$/m)
  assert.doesNotMatch(lines, /hunter2|s3cret/)
  const text = toolchainText({ domains: ["backend"], tools: {}, packages: {}, stack: readStack(dir), stackState: state, hosted: [], root: dir })
  assert.match(text, /Confirmed on this computer: app http:\/\/127\.0\.0\.1:\d+\/, a local database \(not answering now\), queue amqp:\/\/guest:\*\*\*\*@/)
  assert.doesNotMatch(text, /hunter2|s3cret/)
  live.close()
})

test("HX1B-STACK-06: the command line takes them all, refuses a hosted one with exit code 1, and shows them", { skip: process.platform === "win32" && "uses an sh script as kubectl" }, async () => {
  const { spawnSync } = await import("node:child_process")
  const { ROOT } = await import("./helpers.js")
  const bin = folder()
  writeFileSync(join(bin, "kubectl"), '#!/bin/sh\ncase "$*" in *kind-dev*) printf https://127.0.0.1:52013;; *) printf https://35.1.2.3;; esac\n')
  chmodSync(join(bin, "kubectl"), 0o755)
  const dir = folder()
  mkdirSync(join(dir, "data"))
  const kriya = (...args) => spawnSync(process.execPath, [join(ROOT, "bin", "kriya.js"), "stack", ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } })
  const ok = kriya("use", "--service", "redis=redis://127.0.0.1:9", "--service", "s3=http://localhost:9", "--cluster", "kind-dev", "--data", "data", "--device", "emulator-5554")
  assert.equal(ok.status, 0, ok.stderr)
  const shown = kriya().stdout
  for (const line of [/^redis: redis:\/\/127\.0\.0\.1:9/m, /^s3: /m, /^Cluster: kind-dev/m, /^Data: data$/m, /^Device: emulator-5554$/m]) assert.match(shown, line)
  const no = kriya("use", "--cluster", "prod")
  assert.equal(no.status, 1)
  assert.match(no.stdout + no.stderr, /cluster/)
  assert.doesNotMatch(readFileSync(stackFile(), "utf8"), /prod/)
})
