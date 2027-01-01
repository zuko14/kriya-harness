import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import vm from "node:vm"

import { handler } from "../plugins/cockpit/index.js"
import { startGatewayProxy } from "../src/gateway-proxy.js"
import { createGovernor } from "../src/governor.js"
import { LIMITED_MS, limitedModels, workerRateLimit } from "../src/orchestra.js"
import { HIDDEN, hider, parseSecrets } from "../src/project-secrets.js"
import { doctorTools } from "../src/doctor.js"
import { HARNESS3_SWITCHES, HARNESS31_SWITCHES, HARNESS32_SWITCHES, HARNESS33_SWITCHES, saveSwitch, STANDALONE_SWITCHES } from "../src/modes.js"
import { addModel, readOwn, removeKey, saveKey, setDailyCap } from "../src/own-models.js"
import { dailyCap, parseCap, spendGuard } from "../src/spend.js"
import { PACKAGE } from "../src/paths.js"
import { toolchainText } from "../src/toolchain.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 4.0 Wave 0 repairs (Kriya-Tavi docs/kriya-harness/upgrade_4.0/FEATURES.md, R4-01 to R4-10):
// each test here failed on 3.2.0. The two that need the real DSH are in hx-r4-wave0-run.test.js.

const listen = (handler) =>
  new Promise((done) => {
    const server = createServer(handler)
    server.listen(0, "127.0.0.1", () => done({ url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) }))
  })

/* ───────────── R4-01: a rate-limited worker ───────────── */

test("R4-01a: one request never waits on 429s past DSH's stream limit (which would start the whole round again); a 402 settling is unchanged", async () => {
  const calls = { busy: 0, settling: 0 }
  const provider = await listen(async (req, res) => {
    for await (const _ of req);
    const busy = req.url.includes("busy")
    calls[busy ? "busy" : "settling"]++
    const body = busy ? '{"error":{"message":"rate limited"}}' : '{"error":{"message":"in_flight_budget_exhausted"}}'
    res.writeHead(busy ? 429 : 402, { "content-type": "application/json", "retry-after": "0.06" }).end(body)
  })
  const seen = []
  const governor = { acquire: async () => () => {}, observe: (status) => seen.push(status) }
  const route = (path) => ({ url: `${provider.url}/${path}`, model: "m", key: "sk-or-v1-0123456789abcdef", provider: "openrouter" })
  const relay = await startGatewayProxy({ target: null, offline: "offline", encode: false, outageMs: 100, governor, routes: { "own-1": route("busy"), "own-2": route("settling") } })
  const send = (model) => fetch(`${relay.url}/api/harness/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, messages: [] }) })
  try {
    const busy = await send("own-1")
    assert.equal(busy.status, 400)
    assert.match(await busy.text(), /Provider paused/)
    assert.equal(calls.busy, 1)
    assert.deepEqual(seen, [429])
    relay.outage.resume({ choice: "retry", confirmed: true })
    assert.equal((await send("own-2")).status, 402)
    assert.equal(calls.settling, 5)
  } finally {
    await relay.close()
    await provider.close()
  }
})

test("R4-01b: DSH's retries stop on a worker the relay already retried; the head, single-model sessions and other errors keep them", async () => {
  let asked = 0
  const retry = async () => (asked++, { kind: "retry" })
  const run = async (live, code = "RATE_LIMIT", step = 1, { signal, next = retry } = {}) => {
    asked = 0
    const limited = limitedModels()
    const hook = workerRateLimit({ builder: () => live, head: "own-1", relayed: ["own-1", "own-2"], limited })
    const action = await hook({ agent: { id: "a" }, step, failure: { code, message: "429" }, signal }, next)
    return { action, asked, limited: limited.has(live?.tier) }
  }
  assert.deepEqual(await run({ tier: "own-2" }), { action: undefined, asked: 0, limited: true })
  // Not a builder, the head itself, another kind of error: exactly DSH's own answer
  for (const args of [[undefined], [{}], [{ tier: "own-1" }], [{ tier: "own-2" }, "SERVER"], [{ tier: "own-2" }, "TIMEOUT"], [{ tier: "own-2" }, "TRANSPORT"]])
    assert.deepEqual(await run(...args), { action: { kind: "retry" }, asked: 1, limited: false }, JSON.stringify(args))
  // One of Kriya's levels: the relay doesn't retry those, so DSH does; remembered only once DSH gave up
  assert.deepEqual(await run({ tier: "budget" }), { action: { kind: "retry" }, asked: 1, limited: false })
  assert.deepEqual(await run({ tier: "budget" }, "RATE_LIMIT", 1, { next: async () => undefined }), { action: undefined, asked: 0, limited: true })
  // Stopped by the person: nothing is learned about the provider
  assert.deepEqual(await run({ tier: "budget" }, "RATE_LIMIT", 1, { next: async () => undefined, signal: AbortSignal.abort() }), { action: undefined, asked: 0, limited: false })
})

test("R4-01c: a builder in the middle of its work gets one more round for a step before it is given up", async () => {
  let asked = 0
  const limited = limitedModels()
  const live = { tier: "own-2" }
  const hook = workerRateLimit({ builder: () => live, head: "own-1", relayed: ["own-2"], limited })
  const fail = (step) => hook({ agent: { id: "a" }, step, failure: { code: "RATE_LIMIT" } }, async () => (asked++, { kind: "retry" }))
  assert.deepEqual(await fail(5), { kind: "retry" })
  assert.equal(limited.has("own-2"), false, "a short limit it recovers from is not remembered")
  assert.deepEqual(await fail(9), { kind: "retry" }, "a later step gets its own")
  assert.equal(await fail(9), undefined)
  assert.equal(asked, 2)
  assert.equal(limited.has("own-2"), true)
})

test("R4-01d: a rate-limited model rests for a while, then is used again", () => {
  let now = 1_000
  const limited = limitedModels({ now: () => now })
  assert.equal(limited.has("own-2"), false)
  limited.note("own-2")
  assert.equal(limited.has("own-2"), true)
  assert.equal(limited.has("own-3"), false)
  assert.equal(limited.has(undefined), false)
  now += LIMITED_MS - 1
  assert.equal(limited.has("own-2"), true)
  now += 1
  assert.equal(limited.has("own-2"), false)
})

test("R4-01g: one model's 429s slow that model only: the lead and Kriya's own levels keep the shared pace", async () => {
  let now = 0
  const timers = []
  const g = createGovernor({ now: () => now, setTimer: (fn, ms) => (timers.push({ fn, at: now + ms }), timers.at(-1)), clearTimer: (t) => timers.splice(timers.indexOf(t), 1) })
  const advance = (ms) => {
    now += ms
    for (const t of timers.filter((x) => x.at <= now)) (timers.splice(timers.indexOf(t), 1), t.fn())
  }
  for (let i = 0; i < 6; i++) g.observe(429, "own-2")
  assert.equal(g.state().rpm, 54)
  assert.equal(g.state().limited, 6)
  const order = []
  const ask = (model) => g.acquire({ model }).then((release) => (order.push(model ?? "kriya"), release()))
  const settle = () => new Promise((r) => setImmediate(r))
  const all = [ask("own-2"), ask("own-2"), ask("own-1"), ask(undefined)]
  await settle()
  assert.deepEqual(order, ["own-2", "own-1", "kriya"], "only own-2's second request waits")
  // A shorter wait that comes later isn't held behind a longer one
  for (let i = 0; i < 51; i++) await g.acquire({ model: "own-1" }).then((release) => release())
  advance(30_000)
  const late = ask("own-1")
  await settle()
  assert.equal(order.length, 3, "the shared 54 a minute still counts every model's requests")
  advance(33_000)
  await Promise.all([...all, late])
  assert.deepEqual(order.slice(3).sort(), ["own-1", "own-2"])
  // Kriya's own refusal still slows everything
  g.observe(429)
  assert.equal(g.state().rpm, 27)
  g.close()
})

/* ───────────── R4-02: encoded and cut secrets (every value here is made up) ───────────── */

const SECRET = "sk_test_FAKE_abc123DEF456ghi789JKL"
const TOKEN = "9f8e7d6c5b4a39281706f5e4d3c2b1a0"
const PASS = "S3cr3tPw"
const ENV = `# settings\nPORT=3000\nDATABASE_URL="postgres://app:${PASS}@db.local:5432/x"\nSTRIPE_SECRET_KEY=${SECRET}\nPROJECT_AUTH_ID=my-long-project-name-a1b2c3d4e5f6\nWEBHOOK_TOKEN=${TOKEN}\nPIN=4321\n`
const hide = hider(parseSecrets(ENV, ".env"))
const chunks = (text, n) => text.match(new RegExp(`[\\s\\S]{1,${n}}`, "g"))
const bytes = [...Buffer.from(ENV)]
const hex = (list) => list.map((b) => b.toString(16).padStart(2, "0"))
const ascii = (list) => list.map((b) => (b > 31 && b < 127 ? String.fromCharCode(b) : ".")).join("")
const dump = (line) => Array.from({ length: Math.ceil(bytes.length / 16) }, (_, i) => line(bytes.slice(i * 16, i * 16 + 16), i * 16)).join("\n")

/** Whether any of the file's values can still be read out of a text: plainly, or by decoding what is left in it */
const readable = (text) => {
  const runs = text.match(/[A-Za-z0-9+/_-]{8,}/g) ?? []
  const spaced = text.split("\n").map((l) => (l.replace(/^[ \t]*0[0-9a-f]{5,15}:?/i, "").match(/^(?:[ \t]*[0-9a-f]{2}){1,16}/i)?.[0] ?? "").replace(/\s/g, "")).join("")
  const all = [text, runs.join(""), ...[runs.join(""), ...runs].flatMap((r) => [0, 1, 2, 3].map((k) => Buffer.from(r.slice(k), "base64").toString("latin1").replaceAll("\0", ""))), ...[spaced, ...runs].map((r) => Buffer.from(r, "hex").toString("latin1"))]
  return [SECRET, PASS, TOKEN, "PIN=4321"].filter((v) => all.some((t) => t.includes(v)))
}

test("R4-02a: a secret file as base64 is hidden whole: one line, wrapped, numbered, URL-safe, cut at its start, UTF-16", () => {
  const b64 = Buffer.from(ENV).toString("base64")
  const cases = {
    "one line": b64,
    "wrapped at 76 (GNU base64)": chunks(b64, 76).join("\n"),
    "wrapped at 64 with CRLF (openssl, certutil)": chunks(b64, 64).join("\r\n"),
    "wrapped at 50": chunks(b64, 50).join("\n"),
    "numbered as the read tool does": chunks(b64, 76).map((l, i) => `${i + 1}: ${l}`).join("\n"),
    "cat -n": chunks(b64, 76).map((l, i) => `${String(i + 1).padStart(6)}\t${l}`).join("\n"),
    "in JSON inside JSON": JSON.stringify({ args: JSON.stringify({ content: chunks(b64, 76).join("\n") }) }),
    "URL-safe, without padding": Buffer.from(ENV).toString("base64url"),
    "without its first 5 characters": b64.slice(5),
    "UTF-16 (PowerShell's Unicode)": Buffer.from(ENV, "utf16le").toString("base64"),
    "one value": Buffer.from(SECRET).toString("base64"),
  }
  for (const [name, text] of Object.entries(cases)) {
    assert.notDeepEqual(readable(text), [], `${name}: the case itself must hold a value`)
    const shown = hide(`$ base64 .env\n${text}\nREADME\npackage.json\n`)
    assert.deepEqual(readable(shown), [], `${name}: ${shown}`)
    assert.ok(shown.includes(HIDDEN), name)
    assert.ok(shown.startsWith("$ base64 .env\n") && shown.endsWith("\nREADME\npackage.json\n"), `${name}: what stands around it stays: ${shown}`)
    assert.equal(hide(shown), shown, `${name}: cleaning twice changes nothing more`)
  }
  assert.match(hide(b64), /^\[hidden by Kriya: [^\]]*STRIPE_SECRET_KEY[^\]]*, encoded\]$/)
})

test("R4-02b: a secret file as a hex dump is hidden whole, in the forms xxd, hexdump, od and Format-Hex print", () => {
  const plain = hex(bytes).join("")
  const words = (list) => (hex(list).join("").match(/.{1,4}/g) ?? []).join(" ")
  const swapped = (list) => (hex(list).join("").match(/.{1,4}/g) ?? []).map((w) => (w.length === 4 ? w.slice(2) + w.slice(0, 2) : `00${w}`)).join(" ")
  const at = (n, radix, width) => n.toString(radix).padStart(width, "0")
  const cases = {
    "one line": plain,
    "xxd -p": chunks(plain, 60).join("\n"),
    xxd: dump((l, n) => `${at(n, 16, 8)}: ${words(l).padEnd(39)}  ${ascii(l)}`),
    "hexdump -C": `${dump((l, n) => `${at(n, 16, 8)}  ${hex(l.slice(0, 8)).join(" ")}  ${hex(l.slice(8)).join(" ")}  |${ascii(l)}|`)}\n${at(bytes.length, 16, 8)}`,
    hexdump: `${dump((l, n) => `${at(n, 16, 7)} ${swapped(l)}`)}\n${at(bytes.length, 16, 7)}`,
    "od -tx1": `${dump((l, n) => `${at(n, 8, 7)}    ${hex(l).join("  ")}`)}\n${at(bytes.length, 8, 7)}`,
    "od -An -tx1": dump((l) => ` ${hex(l).join(" ")}`),
    "Format-Hex": dump((l, n) => `${at(n, 16, 16).toUpperCase()} ${hex(l).join(" ").toUpperCase().padEnd(47)} ${ascii(l)}`),
  }
  for (const [name, text] of Object.entries(cases)) {
    const shown = hide(`$ dump .env\n${text}\nREADME\ndone, 3 files\n`)
    assert.deepEqual(readable(shown), [], `${name}: ${shown}`)
    assert.match(shown, /^\$ dump \.env\n\[hidden by Kriya: [^\]]*, encoded\]\nREADME\ndone, 3 files\n$/, name)
    assert.equal(hide(shown), shown, name)
  }
})

test("R4-02c: a random-looking piece of a secret is hidden where it is a word of its own", () => {
  for (const [text, gone, kept] of [
    [`echo \${KEY:13} -> ${SECRET.slice(13)}`, SECRET.slice(13), "echo ${KEY:13} -> "],
    [`token ${TOKEN.slice(0, 16)}...`, TOKEN.slice(0, 16), "..."],
    [`const key = "sk_test_FAKE" + "_${SECRET.slice(13)}"`, SECRET.slice(13), 'const key = "sk_test_FAKE" + "'],
    [JSON.stringify({ content: `a\n${TOKEN.slice(8, 24)}\nb` }), TOKEN.slice(8, 24), '{"content":"a\\n'],
  ]) {
    const shown = hide(text)
    assert.ok(!shown.includes(gone), shown)
    assert.ok(shown.includes(kept), shown)
    assert.match(shown, /\[hidden by Kriya: part of (?:STRIPE_SECRET_KEY|WEBHOOK_TOKEN)\]/)
    assert.equal(hide(shown), shown)
  }
})

test("R4-02f: the start of a secret beside its own name is hidden, however plain it looks (cut -c, head -c, a shortened output)", () => {
  assert.equal(hide("STRIPE_SECRET_KEY=sk_test_FAKE_abc\nPIN=43"), "STRIPE_SECRET_KEY=[hidden by Kriya: part of STRIPE_SECRET_KEY]\nPIN=43")
  assert.equal(hide('{"STRIPE_SECRET_KEY": "sk_test_FAKE..."}'), '{"STRIPE_SECRET_KEY": "[hidden by Kriya: part of STRIPE_SECRET_KEY]..."}')
  for (const same of ["STRIPE_SECRET_KEY=sk_live_other", "STRIPE_SECRET_KEY=process.env.STRIPE_SECRET_KEY", "OTHER=sk_test_FAKE_abc", "STRIPE_SECRET_KEY=sk_"]) assert.equal(hide(same), same)
})

test("R4-02d: what holds no secret stays byte for byte", () => {
  const jwt = (payload) => [{ alg: "HS256", typ: "JWT" }, payload].map((x) => Buffer.from(JSON.stringify(x)).toString("base64url")).join(".")
  const rsa = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7"
  const mine = hider(parseSecrets(`${ENV}SUPABASE_SERVICE_KEY=${jwt({ iss: "supabase", role: "service" })}.c2lnbmF0dXJlLTEyMzQ1Njc4OTA\nCOOKIE_NAME=appSessionTokenCookie\nAUTH_HOST=us-east-1-prod-2a-cluster9z8y7x\n`, ".env"))
  const pem = hider(parseSecrets(`-----BEGIN PRIVATE KEY-----\n${rsa}\n-----END PRIVATE KEY-----\n`, "server.key"))
  const other = Buffer.from("PORT=8080\nNAME=shop\nhello there, this is an ordinary file with several lines of text in it\n".repeat(6))
  const texts = [
    "src/components/checkout/PaymentForm\nsrc/components/checkout/CardFields\nREADME\n",
    "commit 3f786850e387550fdab836ed7e6dc881de23001b\ncommit 89e6c98d92887913cadf06b2adb97f26cde4849b",
    'the project is my-long-project-name, its cookie appSession, its zone us-east-1-prod-2a; sk_test_ keys are for tests',
    `another token: ${jwt({ iss: "someone", role: "anon" })}.b3RoZXItc2lnbmF0dXJlLWhlcmU`,
    `-----BEGIN PUBLIC KEY-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAu1SU1LfVLPHCozMxH2Mo\n-----END PUBLIC KEY-----`,
    '"integrity": "sha512-9NET910DNaIPngYnLLPeg+Ogzqsi9uM4mSboU5y6p8S5DzMTVEsJZrawi+BoDNUVBa2DhJqQYUFvMDfgU062LQ=="',
    chunks(other.toString("base64"), 76).join("\n"),
    [...other].map((b) => b.toString(16).padStart(2, "0")).join(" "),
    "00000000: 4865 6c6c 6f2c 2077 6f72 6c64 210a       Hello, world!.",
    "550e8400-e29b-41d4-a716-446655440000 C:\\new\\templates\\report2024q3v2final 0123456789",
  ]
  for (const text of texts) for (const h of [hide, mine, pem]) assert.equal(h(text), text)
})

test("R4-02e: long texts stay fast: no pattern here goes quadratic", () => {
  const big = [Buffer.alloc(1_500_000, 7).toString("base64"), "a/b-c_d ".repeat(120_000), "0a 1b 2c 3d 4e 5f 6a 7b\n".repeat(40_000), `${"x".repeat(75)}\n`.repeat(12_000), "src/lib/index.js:12: const value = readFileSync(path)\n".repeat(18_000)]
  const began = performance.now()
  for (const text of big) assert.equal(hide(text), text)
  const ms = Math.round(performance.now() - began)
  assert.ok(ms < 6_000, `${ms} ms for ${big.reduce((n, t) => n + t.length, 0)} characters`)
})

/* ───────────── R4-03: Python packages nobody read are unknown ───────────── */

test("R4-03: packages outside the project's own environment are called unknown, with a lookup that imports nothing", async () => {
  const seen = { domains: ["ml"], tools: { python3: { state: "ready", version: "3.13.1" }, jupyter: { state: "missing" } }, packages: {}, root: process.cwd() }
  const text = toolchainText(seen)
  assert.match(text, /Python packages weren't read/)
  assert.match(text, /unknown, not missing/)
  assert.ok(text.includes(`python3 -c "import importlib.util as u; print(u.find_spec('torch'))"`), text)
  // With an environment: its list is known, everything outside it isn't
  const env = toolchainText({ ...seen, packages: { python: { version: "3.12.4", folder: ".venv", packages: ["pandas 2.2.3"] } } })
  assert.match(env, /Python environment \.venv \(3\.12\.4\): pandas 2\.2\.3\.\nPython packages outside \.venv weren't read/)
  // The program's own name (Windows has `python`)
  assert.ok(toolchainText({ ...seen, tools: { python3: { state: "ready", as: "python" } } }).includes('python -c "import'))
  // Kept when a long report is cut, and nothing said where there is no Python to ask
  const crowded = toolchainText({ ...seen, stack: { app: "http://127.0.0.1:3000", services: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`service${i}`, "http://127.0.0.1:4000"])) } })
  assert.ok(crowded.length <= 1200 && crowded.includes("unknown, not missing"), crowded)
  for (const state of ["missing", "broken"]) assert.doesNotMatch(toolchainText({ ...seen, tools: { python3: { state } } }), /weren't read/)
  // The person sees the same in `kriya doctor`
  const lines = []
  await doctorTools({ say: (l) => lines.push(l), look: async () => seen })
  assert.ok(lines.some((l) => /^note  Python packages weren't read/.test(l)), lines.join("\n"))
})

/* ───────────── R4-04, R4-05: `kriya doctor` signed out ───────────── */

/** The real `kriya` with none of this shell's Kriya settings, a home of its own and an empty folder to stand in */
function cli() {
  const home = mkdtempSync(join(tmpdir(), "kriya-r4-"))
  const cwd = mkdtempSync(join(tmpdir(), "kriya-r4-cwd-"))
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("KRIYA_")))
  const run = (args, env = {}) => {
    const r = spawnSync(process.execPath, [join(ROOT, "bin", "kriya.js"), ...args], { cwd, encoding: "utf8", env: { ...clean, KRIYA_HOME: home, KRIYA_LOCAL_MODEL: "off", ...env } })
    return { code: r.status, out: r.stdout, err: r.stderr }
  }
  const signIn = () => writeFileSync(join(home, "device.json"), JSON.stringify({ url: "https://kriya.invalid", token: "krh_test", deviceId: "d1" }), { mode: 0o600 })
  return { home, run, signIn }
}

test("R4-04: signed out is Standalone Mode, not a failed check; --account asks for the account", { timeout: 120_000 }, () => {
  const { home, run, signIn } = cli()
  const alone = run(["doctor"])
  assert.equal(alone.code, 0, alone.out)
  assert.doesNotMatch(alone.out, /FAIL/)
  assert.match(alone.out, /^ok {4}signed out: Standalone Mode/m)
  assert.match(alone.out, /^note {2}no model of your own is set up yet — /m)
  const file = join(home, "own-models.json")
  saveKey("openrouter", "sk-or-v1-0123456789abcdef", undefined, file)
  addModel("openrouter", "x/y", 65_536, file)
  const own = run(["doctor"])
  assert.match(own.out, /^ok {4}your own models: OpenRouter · x\/y$/m)
  assert.doesNotMatch(own.out, /0123456789abcdef/)
  const asked = run(["doctor", "--account"])
  assert.equal(asked.code, 1)
  assert.match(asked.out, /^FAIL {2}signed in — run kriya login$/m)
  // Signed in, an account that can't be reached still fails, with or without the option
  signIn()
  const bad = run(["doctor"])
  assert.equal(bad.code, 1)
  assert.match(bad.out, /^ok {4}signed in to https:\/\/kriya\.invalid$/m)
  assert.match(bad.out, /^FAIL {2}Kriya account reachable/m)
  assert.doesNotMatch(bad.out, /Standalone/)
})

test("R4-05: signed out, `kriya doctor --features` shows each switch as `kriya` starts it", { timeout: 120_000 }, () => {
  const { home, run, signIn } = cli()
  const states = (out) => Object.fromEntries([...out.matchAll(/^ {2}(on|off|unavailable) +([\w-]+) /gm)].map(([, state, flag]) => [flag, state]))
  const flags = [...HARNESS3_SWITCHES, ...HARNESS31_SWITCHES, ...HARNESS32_SWITCHES, ...HARNESS33_SWITCHES]
  const alone = run(["doctor", "--features"])
  // What this computer lacks (gh, a browser) is shown, but nobody asked for it: no failure
  assert.equal(alone.code, 0, alone.out)
  const seen = states(alone.out)
  assert.deepEqual(Object.keys(seen).sort(), [...flags].sort())
  for (const flag of flags) assert.equal(seen[flag] === "off", !STANDALONE_SWITCHES.includes(flag), `${flag} is ${seen[flag]}`)
  assert.equal(seen.decisions, "on")
  assert.doesNotMatch(alone.out, /all off by default|off in signed-in mode/)
  assert.match(alone.out, /Standalone Mode/)
  // The person's own choices win: a variable, the Developer tab, a flag
  assert.equal(states(run(["doctor", "--features"], { KRIYA_DECISIONS: "off" }).out).decisions, "off")
  assert.equal(states(run(["doctor", "--features", "--no-steer"]).out).steer, "off")
  saveSwitch("diagnostics", false, join(home, "switches.json"))
  assert.equal(states(run(["doctor", "--features"]).out).diagnostics, "off")
  // One they turned on that can't work here is still a failure
  assert.equal(run(["doctor", "--features"], { KRIYA_MISSION: "on", KRIYA_GOVERNOR: "off" }).code, 1)
  // Signed in, nothing turns on by itself
  signIn()
  const device = run(["doctor", "--features"])
  assert.equal(device.code, 0, device.out)
  assert.deepEqual([...new Set(Object.values(states(device.out)))], ["off"])
  assert.match(device.out, /all off by default/)
})

/* ───────────── R4-10: a daily limit for the person's own paid models ───────────── */

const PAID = "sk-or-v1-0123456789abcdef"
const ownStore = () => join(mkdtempSync(join(tmpdir(), "kriya-r4-own-")), "own-models.json")

test("R4-10a: the limit comes from the shell, else from what the person saved; an unusable one is known, never silent", () => {
  assert.deepEqual(["0.50", " 2 ", "$5", "1000"].map(parseCap), [500_000, 2_000_000, 5_000_000, 1_000_000_000])
  for (const bad of [undefined, null, "", "0", "-1", "1e3", "0,50", "5 dollars", "1000.01"]) assert.equal(parseCap(bad), null, String(bad))
  const file = ownStore()
  assert.deepEqual(dailyCap({ env: {}, file }), { microUsd: null, from: null })
  saveKey("openrouter", PAID, undefined, file)
  setDailyCap(500_000, file)
  assert.deepEqual(dailyCap({ env: {}, file }), { microUsd: 500_000, from: "saved" })
  assert.deepEqual(dailyCap({ env: { KRIYA_DAILY_CAP_USD: "2" }, file }), { microUsd: 2_000_000, from: "shell" })
  assert.deepEqual(dailyCap({ env: { KRIYA_DAILY_CAP_USD: "two" }, file }), { microUsd: 500_000, from: "saved", unusable: true })
  // An integer or nothing, whatever the file says; and it outlives a removed key
  for (const bad of [0, -5, 0.5, "5", 1_000_000_001]) assert.throws(() => setDailyCap(bad, file), /limit/, String(bad))
  removeKey("openrouter", file)
  assert.equal(readOwn(file).dailyCapMicroUsd, 500_000)
  writeFileSync(file, JSON.stringify({ ...readOwn(file), dailyCapMicroUsd: "lots" }))
  const cap = () => dailyCap({ env: {}, file })
  assert.deepEqual(cap(), { microUsd: 0, from: "damaged", unusable: true })
  assert.match(spendGuard({ file: file + ".spend", cap }).refusal(), /Repair own-models/)
  assert.deepEqual(dailyCap({ env: { KRIYA_DAILY_CAP_USD: "2" }, file }), { microUsd: 2_000_000, from: "shell" })
})

test("R4-10b: a saved limit applies to the very next request, and its refusal says where to change it", () => {
  const file = ownStore()
  saveKey("openrouter", PAID, undefined, file)
  const guard = spendGuard({ file: join(mkdtempSync(join(tmpdir(), "kriya-r4-spend-")), "own-spend.json"), cap: () => dailyCap({ env: {}, file }) })
  guard.add({ provider: "openrouter", reportedCostMicroUsd: 700_000 })
  assert.equal(guard.refusal(), null, "no limit: nothing is refused")
  setDailyCap(500_000, file)
  assert.match(guard.refusal(), /daily limit for your own paid models \(\$0\.50\) is used up: \$0\.70 today.*Developer tab/)
  setDailyCap(1_000_000, file)
  assert.equal(guard.refusal(), null)
  setDailyCap(null, file)
  assert.equal(guard.refusal(), null)
})

test("R4-10f: what was spent counts towards the limit also when it can't be written down", () => {
  // Fail the actual counter write. A directory is now damaged even before the first charge.
  const file = join(freshHome(), "own-spend.json")
  let day = 23
  const guard = spendGuard({ file, write: () => { throw Error("disk failure") }, capMicroUsd: 500_000, now: () => new Date(2026, 11, day, 12) })
  guard.add({ provider: "openrouter", reportedCostMicroUsd: 300_000 })
  assert.equal(guard.refusal(), null)
  guard.add({ provider: "openrouter", reportedCostMicroUsd: 300_000 })
  assert.equal(guard.today().microUsd, 600_000)
  assert.match(guard.refusal(), /used up/)
  day = 24
  assert.equal(guard.today().microUsd, 0)
})

test("R4-10c: the Developer tab saves a limit with the key or alone, checks it before it keeps the key, and never shows the key", async () => {
  const file = ownStore()
  const tab = handler({ ownOn: () => true, ownFile: file, folderOf: async () => undefined })
  const act = (body) => tab.modelsAct(new Request("http://127.0.0.1/", { method: "POST", body: JSON.stringify(body) }))
  assert.deepEqual((await tab.models()).own.cap, { limit: null, from: null })
  await assert.rejects(act({ action: "own.key.save", provider: "openrouter", key: PAID, cap: "a lot" }), /US dollars/)
  assert.deepEqual(readOwn(file).keys, {}, "a limit that can't be read stops the key too, so it never runs without one by mistake")
  const saved = await act({ action: "own.key.save", provider: "openrouter", key: PAID, cap: "2.50" })
  assert.deepEqual(saved.own.cap, { limit: "$2.50", from: "saved" })
  assert.ok(!JSON.stringify(saved).includes(PAID))
  assert.equal(JSON.parse(readFileSync(file, "utf8")).dailyCapMicroUsd, 2_500_000)
  // Another key without a limit keeps the one there is; null takes it away
  assert.deepEqual((await act({ action: "own.key.save", provider: "groq", key: PAID })).own.cap, { limit: "$2.50", from: "saved" })
  assert.deepEqual((await act({ action: "own.cap", cap: null })).own.cap, { limit: null, from: null })
  await assert.rejects(act({ action: "own.cap", cap: "" }), /US dollars/)
})

test("R4-10d: the API keys page asks for a limit with a new key, and says plainly when there is none", () => {
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) }),
    Fragment: "f",
    useState: (v) => [typeof v === "function" ? v() : v, () => {}],
    useEffect: () => {},
    useCallback: (f) => f,
    useRef: () => ({}),
  }
  const render = (n) => (Array.isArray(n) ? n.map(render) : !n || typeof n !== "object" ? n : typeof n.type === "function" ? render(n.type({ ...n.props, children: n.children })) : { ...n, children: n.children.map(render) })
  const text = (n) => (n === null || n === undefined || typeof n === "boolean" ? "" : typeof n !== "object" ? String(n) : Array.isArray(n) ? n.map(text).join("") : text(n.children))
  const all = (n, type) => (Array.isArray(n) ? n.flatMap((x) => all(x, type)) : n && typeof n === "object" ? [...(n.type === type ? [n] : []), ...all(n.children, type)] : [])
  let spec
  vm.runInNewContext(readFileSync(join(ROOT, "plugins", "cockpit", "client.js"), "utf8"), { window: { __ModuleLoader__: { load: (s) => (spec = s) } }, URL, URLSearchParams })
  const C = spec.factory(() => react)
  const own = (cap, saved = true) => ({ providers: [{ id: "openrouter", name: "OpenRouter", saved, ...(saved && { last4: "cdef" }), keysUrl: "https://openrouter.ai/settings/keys" }], models: [], choices: [], orchestra: null, cap })
  const page = (o) => render(react.createElement(C.OwnModels, { own: o, run: async () => null, busy: false, changed: false, standalone: true, tab: "keys" }))
  const buttons = (t) => all(t, "button").map(text)

  const none = page(own({ limit: null, from: null }))
  assert.match(text(none), /No daily limit/)
  assert.match(text(none), /nothing stops these models from spending/)
  assert.deepEqual(buttons(none), ["Set a limit", "Replace", "Remove"])
  const set = page(own({ limit: "$2.50", from: "saved" }))
  assert.match(text(set), /\$2\.50 a day/)
  assert.deepEqual(buttons(set), ["Change", "Remove limit", "Replace", "Remove"])
  // From the shell: shown, and changed where it was set
  const shell = page(own({ limit: "$1.00", from: "shell" }))
  assert.match(text(shell), /\$1\.00 a day.*KRIYA_DAILY_CAP_USD/)
  assert.deepEqual(buttons(shell), ["Replace", "Remove"])
  // What is counted is said beside it: a provider that reports no cost can't be stopped by it
  for (const t of [none, set, shell]) assert.match(text(t), /cost your provider reports/)
  assert.deepEqual([...C.modelsSummary(own({ limit: null, from: null }))], ["OpenRouter · 0 models · no daily limit", "ok"])
  assert.deepEqual([...C.modelsSummary(own({ limit: "$2.50", from: "saved" }))], ["OpenRouter · 0 models · $2.50 a day", "ok"])
  // No key yet: nothing to limit; the form for a new key asks (its field is in the form the page opens)
  assert.doesNotMatch(text(page(own({ limit: null, from: null }, false))), /daily limit/i)
  const form = (cap) => render(C.KeyLimit({ cap, limit: "", setLimit: () => {} }))
  assert.equal(all(form({ limit: null, from: null }), "input")[0].props["aria-label"], "Daily limit in US dollars")
  assert.match(text(form({ limit: null, from: null })), /Leave it empty for no limit.*cost your provider reports/)
  assert.equal(form({ limit: "$2.50", from: "saved" }), null)
  assert.equal(form(undefined), null)
})

/* ───────────── R4-06: the README says what is published ───────────── */

test("R4-06: the README names the version being published and both ways to start, so it can't go stale unseen", () => {
  const readme = readFileSync(join(ROOT, "README.md"), "utf8")
  assert.ok(readme.includes(`Version ${PACKAGE.version} is on npm as [\`${PACKAGE.name}\`]`), `the status line must name ${PACKAGE.version}`)
  assert.doesNotMatch(readme, /Status: alpha|Not published to npm/i)
  assert.ok(readme.includes(`npm install -g ${PACKAGE.name}`))
  assert.match(readme, /### Standalone Mode/)
  assert.match(readme, /### Signed in to Kriya/)
  assert.match(readme, /Built on DeepSeek Harness/)
})
