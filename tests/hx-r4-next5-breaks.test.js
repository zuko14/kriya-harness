import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

import { breaks, breaksText } from "../src/breaks.js"
import { misfits } from "../src/compat.js"
import { git, put, repo } from "./fixtures/hx/exits.js"

// Harness 4.0 Wave N5, H4-35: did you break a caller? Fifteen changes with the right answer, five of them harmless, on
// real repositories; and what can't be followed is said, never passed.

const BIN = fileURLToPath(new URL("../bin/kriya.js", import.meta.url))
const user = (more = {}) => ({ type: "object", required: ["id"], properties: { id: { type: "string" }, userName: { type: "string" }, state: { type: "string", enum: ["on", "off"] } }, ...more })
const api = ({ request = { type: "object", required: ["a"], properties: { a: { type: "string" }, b: { type: "string" } } }, response = user(), parameters = [{ name: "q", in: "query" }], paths = {} } = {}) =>
  JSON.stringify({ openapi: "3.0.0", info: { title: "t", version: "1" }, paths: { "/users": { post: { parameters, requestBody: { content: { "application/json": { schema: request } } }, responses: { 200: { content: { "application/json": { schema: response } } } } } }, ...paths } }, null, 1)
const SDL = 'type Query { user(id: ID!): User }\ntype User {\n  id: ID!\n  "the name" name: String!\n  role: Role\n}\nenum Role { ADMIN MEMBER }\ninput NewUser { name: String!, age: Int }\n'

/** What `breaks` says of one change */
async function changed(before, after) {
  const dir = repo(before)
  put(dir, after)
  const r = await breaks(dir)
  return { r, text: breaksText(r) }
}
const caller = { "src/main.js": 'import { greet, Color } from "./api.js"\nimport "./schema.js"\ngreet("x")\n' }
const lib = (body) => ({ "package.json": '{"name":"p","main":"src/index.js"}', "src/index.js": 'export * from "./api.js"\n', "src/api.js": body })

const PAIRS = [
  // ten that break
  ["an export removed", { "src/api.js": "export function greet(a) {}\nexport const Color = 1\n", ...caller }, { "src/api.js": "export const Color = 1\n" }, /src\/api\.js: `greet` is no longer exported \(named in src\/main\.js\)/],
  ["a new required argument", { "src/api.js": "export function greet(name) {}\n", ...caller }, { "src/api.js": "export function greet(name, lang) {}\n" }, /`greet` now requires `lang`/],
  ["an option no longer read", { "src/api.js": "export const greet = ({ name, loud }) => name\n", ...caller }, { "src/api.js": "export const greet = ({ name }) => name\n" }, /no longer reads `loud`/],
  ["a public library function removed", lib("export function one() {}\nexport function two() {}\n"), { "src/api.js": "export function one() {}\n" }, /`two` is no longer exported/],
  ["a response field removed", { "openapi.json": api() }, { "openapi.json": api({ response: user({ properties: { id: { type: "string" } } }) }) }, /userName` was removed/],
  ["a request field newly required", { "openapi.json": api() }, { "openapi.json": api({ request: { type: "object", required: ["a", "b"], properties: { a: { type: "string" }, b: { type: "string" } } } }) }, /now requires `b`/],
  ["a new required parameter", { "openapi.json": api() }, { "openapi.json": api({ parameters: [{ name: "q", in: "query" }, { name: "tenant", in: "header", required: true }] }) }, /now requires `tenant`/],
  ["an enum that loses a value, in YAML", { "openapi.yaml": "openapi: 3.0.0\ncomponents:\n  schemas:\n    Plan:\n      type: string\n      enum: [free, pro, team]\n" }, { "openapi.yaml": "openapi: 3.0.0\ncomponents:\n  schemas:\n    Plan:\n      type: string\n      enum: [free, pro]\n" }, /Plan` no longer accepts `team`/],
  ["a GraphQL field removed and one that may now be null", { "schema.graphql": SDL }, { "schema.graphql": SDL.replace("  role: Role\n", "").replace("name: String!\n", "name: String\n") }, /`User\.name` was `String!`, and is `String`[\s\S]*`User\.role` was removed/],
  ["a GraphQL input that now requires a field, and an enum value gone", { "schema.graphql": SDL }, { "schema.graphql": SDL.replace("age: Int }", "age: Int, email: String! }").replace("ADMIN MEMBER", "ADMIN") }, /`Role` no longer has `MEMBER`[\s\S]*`NewUser` now requires `email`/],
  // five that don't
  ["reordered keys and a new optional field", { "openapi.json": api() }, { "openapi.json": api({ response: { properties: { state: { enum: ["on", "off"], type: "string" }, userName: { type: "string" }, id: { type: "string" }, nick: { type: "string" } }, required: ["id"], type: "object" } }) }, null],
  ["a new optional request field, a looser limit, new words", { "openapi.json": api({ request: { type: "object", properties: { a: { type: "string", maxLength: 3, description: "old" } } } }) }, { "openapi.json": api({ request: { type: "object", properties: { a: { type: "string", maxLength: 9, description: "new" }, c: { type: "string" } } } }) }, null],
  ["a new optional argument and a new export", { "src/api.js": "export function greet(name) {}\n", ...caller }, { "src/api.js": "export function other() {}\nexport function greet(name, lang = 'en') {}\n" }, null],
  ["GraphQL reordered, a new type, a new optional argument and input field", { "schema.graphql": SDL }, { "schema.graphql": "type Team { id: ID! }\n" + SDL.replace("user(id: ID!): User", "user(id: ID!, deep: Boolean): User").replace("age: Int }", "age: Int, nick: String, tz: String! = \"UTC\" }") }, null],
  ["a GraphQL type moved to another file", { "schema.graphql": SDL, "extra.graphql": "scalar Date\n" }, { "schema.graphql": SDL.replace("enum Role { ADMIN MEMBER }\n", ""), "extra.graphql": "scalar Date\nenum Role { ADMIN MEMBER }\n" }, null],
]

for (const [name, before, after, want] of PAIRS)
  test(`H4-35: ${want ? "breaks" : "harmless"}: ${name}`, { timeout: 60_000 }, async () => {
    const { r, text } = await changed(before, after)
    if (want) assert.match(text, want)
    else {
      assert.deepEqual(r.items, [])
      assert.equal(breaksText(r, { quiet: true }), "")
    }
    assert.doesNotMatch(text, /\bsafe\b/i)
  })

test("H4-35: fifteen pairs, five harmless", () => assert.deepEqual([PAIRS.length, PAIRS.filter((p) => !p[3]).length], [15, 5]))

test("H4-35: an internal export is left out and counted; a YAML anchor and a $ref to another file are not followed", { timeout: 60_000 }, async () => {
  const internal = await changed({ ...lib("export const x = 1\n"), "src/util.js": "export function helper() {}\nexport function kept() {}\n" }, { "src/util.js": "export function kept() {}\n" })
  assert.deepEqual(internal.r.items, [])
  assert.equal(internal.r.internal, 1)
  assert.match(internal.text, /1 changed export left out as internal/)
  const planted = await changed(
    { "a.yaml": "openapi: 3.0.0\ncomponents:\n  schemas:\n    A: { type: string }\n", "b.json": '{"openapi":"3.0.0","components":{"schemas":{"B":{"$ref":"./other.json#/B"}}}}', "m.go": "package m\n" },
    { "a.yaml": "openapi: 3.0.0\nx: &base { type: string }\ncomponents:\n  schemas:\n    A: *base\n", "b.json": '{"openapi":"3.0.0","components":{"schemas":{"B":{"$ref":"./other.json#/B"}}}} ', "m.go": "package m\nfunc X() {}\n" }
  )
  for (const said of [/Not followed, so not checked/, /a\.yaml: line 2: .*anchor/, /b\.json: a \$ref to another file \(\.\/other\.json#\/B\) isn't followed/, /m\.go: its names aren't read/]) assert.match(planted.text, said)
  const typed = await changed({ "src/t.ts": "export interface User { name: string }\n" }, { "src/t.ts": "export interface User { userName: string }\n" })
  assert.match(typed.text, /the type `User` changed; a type's shape isn't compared/)
})

test("H4-35: an enum's added value is for readers, a removed one for senders (HXR-158)", () => {
  const json = (v) => ({ path: "x.json", text: JSON.stringify(v) })
  const doc = (request, response) => ({ request: { type: "string", enum: request }, response: { type: "string", enum: response } })
  // misfits(provider, user)
  const fit = (provider, user) => misfits(json(provider), json(user)).join("\n")
  assert.match(fit(doc(["a"], ["a", "b"]), doc(["a"], ["a"])), /response\.enum can also be "b"/)
  assert.match(fit(doc(["a"], ["a"]), doc(["a", "b"], ["a"])), /request\.enum has "b"/)
  assert.equal(fit(doc(["a", "c"], ["a"]), doc(["a"], ["a", "b"])), "", "more is accepted, and less is sent back")
  assert.match(fit({ enum: ["a", "b"] }, { enum: ["a"] }), /can also be "b"/)
})

test("H4-35: kriya breaks, since a commit, with a terminal's exit 0 and git untouched", { timeout: 60_000 }, () => {
  const dir = repo({ "src/api.js": "export function greet(a) {}\n", ...caller })
  put(dir, { "src/api.js": "export function hello(a) {}\n" })
  git(dir, "commit", "-qam", "rename")
  const before = git(dir, "status", "--porcelain").out
  const run = (...args) => execFileSync(process.execPath, [BIN, "breaks", ...args], { cwd: dir, encoding: "utf8" })
  assert.match(run("--since", "HEAD~1"), /`greet` is no longer exported \(named in src\/main\.js\)/)
  assert.match(run(), /Nothing Kriya can compare changed/)
  assert.equal(git(dir, "status", "--porcelain").out, before)
  assert.throws(() => run("--since", "nope"), /no commit nope/)
})
