import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test } from "node:test"

import { projectGuard } from "../plugins/keyguard/index.js"
import { findSecretFiles, HIDDEN, hideDeep, hider, namedFiles, parseSecrets, projectSecrets, secretFile } from "../src/project-secrets.js"
import { safeRealpath } from "../src/skill-switches.js"
import { folder, spikeRun } from "./fixtures/hx/spike.js"

// HXR-123a (owner, 2026-12-22): what a project's .env and files like it hold never reaches a model provider.
// Every value here is made up.

const KEY = "sk_test_FAKE_abc123DEF456"
const PASSWORD = "S3cr3tPw"
const ENV = `# settings
PORT=3000
NODE_ENV=production
export DATABASE_URL="postgres://app:${PASSWORD}@db.local:5432/x"
STRIPE_SECRET_KEY=${KEY} # live soon
APP_NAME='My Little Shop'
SESSION_PASSPHRASE="correct horse battery"
GREETING="line one
line two"
JWT_SECRET=hunter2x
TZ=Asia/Kolkata
EMPTY=
`
const VALUES = [KEY, PASSWORD, "correct horse battery", "hunter2x", "My Little Shop", "line one", "line two", "=3000", "=production", "=Asia/Kolkata"]
const temp = () => safeRealpath(mkdtempSync(join(tmpdir(), "kriya-secrets-")))
const none = (text, values = VALUES) => values.filter((v) => text.includes(v))

test("HXS-ENV-01: files that keep secrets are known by name; templates, public keys and ordinary files aren't", () => {
  for (const yes of [".env", ".env.local", ".env.production", "api/.env", "C:\\work\\.env", "prod.env", ".envrc", ".dev.vars", ".npmrc", ".netrc", ".pgpass", ".pypirc", ".git-credentials", "credentials.json", ".aws/credentials", "secrets.yml", "secrets.toml", "my-service-account.json", "terraform.tfvars", "server.key", "cert.pem", "id_ed25519"]) assert.ok(secretFile(yes), yes)
  for (const no of [".env.example", ".env.sample", ".env.template", "id_rsa.pub", "env.js", "environment.ts", "keyboard.js", "monkey", "secrets.md", "tokens.css", "package.json", "credentials.test.js", "src/key.ts"]) assert.equal(secretFile(no), false, no)
})

test("HXS-ENV-02: the file itself shows its names and none of its values, plain, quoted or over two lines", () => {
  const hide = hider(parseSecrets(ENV, ".env"))
  const shown = hide(ENV)
  assert.deepEqual(none(shown), [])
  for (const name of ["PORT", "NODE_ENV", "DATABASE_URL", "STRIPE_SECRET_KEY", "APP_NAME", "GREETING", "TZ"]) assert.match(shown, new RegExp(`${name}=["']?\\[hidden by Kriya: ${name}\\]`))
  assert.match(shown, /# live soon/, "a comment stays")
  assert.equal(hide(shown), shown, "cleaning twice changes nothing more")
  // As the read tool shows it, and as JSON inside JSON (a tool call's arguments)
  assert.deepEqual(none(hide(ENV.split("\n").map((l, i) => `${i + 1}: ${l}`).join("\n"))), [])
  assert.deepEqual(none(hide(JSON.stringify({ args: JSON.stringify({ content: ENV }) }))), [])
})

test("HXS-ENV-03: elsewhere only what looks like a secret is hidden; ordinary words and numbers stay", () => {
  const hide = hider(parseSecrets(ENV, ".env"))
  const plain = "It listens on 3000 in production, in Asia/Kolkata, as My Little Shop. hunter2xyz isn't it."
  assert.equal(hide(plain), plain)
  const said = hide(`curl -H "Authorization: Bearer ${KEY}" and ${PASSWORD}, hunter2x; ${Buffer.from(KEY).toString("base64")}; ${encodeURIComponent("correct horse battery")}`)
  assert.deepEqual(none(said, [KEY, PASSWORD, "hunter2x", Buffer.from(KEY).toString("base64"), "correct%20horse"]), [])
  // A value that is another one's name neither loops nor breaks
  const odd = hider(parseSecrets("A_KEY=B_SECRET\nB_SECRET=A_KEY_LONGER1\n", ".env"))
  assert.equal(odd(odd("A_KEY=B_SECRET B_SECRET=A_KEY_LONGER1")), odd("A_KEY=B_SECRET B_SECRET=A_KEY_LONGER1"))
})

test("HXS-ENV-04: JSON, YAML, npm, netrc, tfvars and key files too", () => {
  const block = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7"
  const cases = [
    ["credentials.json", JSON.stringify({ client: { id: "42", client_secret: "abcDEF123456xyz" }, private_key: `-----BEGIN PRIVATE KEY-----\n${block}\n-----END PRIVATE KEY-----\n` }), ["abcDEF123456xyz", block]],
    ["secrets.yml", "db:\n  password: tr0ub4dor&3\n  token: 'abc-DEF-123456'\n", ["tr0ub4dor&3", "abc-DEF-123456"]],
    [".npmrc", "//registry.npmjs.org/:_authToken=npm_FAKEfakeFAKE1234567890\n", ["npm_FAKEfakeFAKE1234567890"]],
    [".netrc", "machine api.example.com login me password s3same0pen\n", ["s3same0pen"]],
    [".pgpass", "db.local:5432:x:app:pgS3cret99\n", ["pgS3cret99"]],
    ["terraform.tfvars", 'db_password = "tfS3cret99"\n', ["tfS3cret99"]],
    ["server.key", `-----BEGIN PRIVATE KEY-----\n${block}\n-----END PRIVATE KEY-----\n`, [block]],
  ]
  for (const [name, text, values] of cases) {
    assert.ok(secretFile(name), name)
    assert.deepEqual(none(hider(parseSecrets(text, name))(`${text}\n${values.join(" ")}`), values), [], name)
  }
})

test("HXS-ENV-05: files are found below the project, named ones anywhere, and changes are followed; an old value stays hidden", () => {
  const root = temp()
  const other = temp()
  mkdirSync(join(root, "apps", "api"), { recursive: true })
  mkdirSync(join(root, "node_modules", "x"), { recursive: true })
  writeFileSync(join(root, "apps", "api", ".env"), `API_KEY=${KEY}\n`)
  writeFileSync(join(root, "node_modules", "x", ".env"), "API_KEY=not-ours-123456\n")
  writeFileSync(join(other, ".env.local"), "OTHER_TOKEN=outside-123456\n")
  assert.deepEqual(findSecretFiles(root), [join(root, "apps", "api", ".env")])
  assert.deepEqual(namedFiles({ command: "cd apps && cat ./api/.env | head; cat .env.example" }, root), [join(root, "api", ".env")])

  // A Windows path keeps its drive and its backslashes, and a quoted one its spaces (elsewhere it is an odd file name)
  const paths = ["C:\\work\\shop\\.env.local", "D:\\my app\\new\\.env", join(other, "my app", ".env")]
  const named = namedFiles({ file_path: paths[0], command: `node --env-file="${paths[1]}" a.js; node --env-file='${paths[2]}' b.js` }, root)
  for (const path of paths) assert.ok(named.includes(resolve(root, path)), `${path}: ${named}`)

  const secrets = projectSecrets()
  secrets.add(root)
  secrets.refresh()
  assert.deepEqual(none(secrets.hide(`${KEY} outside-123456`), [KEY]), [])
  secrets.refresh(namedFiles({ file_path: join(other, ".env.local") }, root))
  assert.deepEqual(none(secrets.hide("outside-123456"), ["outside-123456"]), [])
  writeFileSync(join(root, "apps", "api", ".env"), "API_KEY=rotated-key-987654321\n")
  secrets.refresh()
  assert.deepEqual(none(secrets.hide(`${KEY} rotated-key-987654321`), [KEY, "rotated-key-987654321"]), [])
})

test("HXS-ENV-06: a hidden value can't be written back, and with nothing to hide a request is the same object", async () => {
  const guard = projectGuard()
  assert.match(guard.guard({ name: "write", arguments: { file_path: ".env", content: `A=${HIDDEN}A]\n` } }), /can't be written back/)
  assert.equal(guard.guard({ name: "write", arguments: { file_path: ".env", content: "A=1\n" } }), undefined)
  const messages = [{ role: "user", content: [{ type: "text", text: "hi" }] }]
  assert.equal(hideDeep(messages, (t) => t), messages)
  let sent
  guard.request.call({ stream: () => assert.fail("no second call") }, Object.freeze({ messages }), () => (sent = "as it was"))
  assert.equal(sent, "as it was")
  assert.equal(guard.created({ agent: { session: { header: { cwd: temp() } } } }), undefined, "a value would end DSH's event for the other listeners")
})

const SHELL_TOOL = process.platform === "win32" ? "pwsh" : "bash"

test("HXS-ENV-07: on the real DSH, no request of a session holds a value, however it got there, and programs still read the file", { timeout: 300_000 }, async () => {
  const dir = folder({ ".env": ENV, "use.mjs": "console.log('length', process.env.STRIPE_SECRET_KEY.length, 'in', process.env.NODE_ENV)\n", "leak.mjs": "console.log('the key is ' + process.env.STRIPE_SECRET_KEY)\n" })
  const steps = [
    { name: "read", args: { file_path: ".env" } },
    { name: SHELL_TOOL, args: { command: "node --env-file=.env use.mjs", description: "Use it" } },
    { name: SHELL_TOOL, args: { command: "node --env-file=.env leak.mjs", description: "Print it" } },
    { name: "write", args: { file_path: ".env", content: `STRIPE_SECRET_KEY=${HIDDEN}STRIPE_SECRET_KEY]\nNEW=1\n` } },
  ]
  let n = 0
  const { run, chats } = await spikeRun({ dir, job: `Read .env. By the way, my key is ${KEY}`, chat: (body) => (!body.tools?.length ? { content: "Title" } : n < steps.length ? { toolCall: steps[n++] } : { content: "Done." }) })
  assert.equal(run.code, 0, run.stderr.slice(-800))
  const all = JSON.stringify(chats.map((c) => c.body))
  assert.deepEqual(none(all), [])
  assert.match(all, /my key is \[hidden by Kriya: STRIPE_SECRET_KEY\]/, "what the person typed too")
  const results = chats.at(-1).body.messages.filter((m) => m.role === "tool").map((m) => JSON.stringify(m.content))
  assert.equal(results.length, steps.length, results.join("\n"))
  assert.match(results[0], /Kriya hides the values of secret files/)
  assert.match(results[1], new RegExp(`length ${KEY.length} in production`), "the program got the real values")
  assert.match(results[2], /the key is \[hidden by Kriya: STRIPE_SECRET_KEY\]/)
  assert.match(results[3], /can't be written back/)
})
