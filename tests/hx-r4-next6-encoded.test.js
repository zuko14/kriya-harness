import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { addNever, neverSource, NOT_SENT, withholder } from "../src/never-send.js"
import { safeRealpath } from "../src/skill-switches.js"
import { freshHome } from "./helpers.js"

// Harness 4.x F4-11: the never-send list also finds its files as base64, base64url and hex.

const PLAN = Array.from({ length: 12 }, (_, i) => `Item ${i}: the launch price for tier ${i} is ${137 * i + 41} rupees & more?>`).join("\n") + "\n"
const ENV = "DB=pg-7Qz!x9\n"

function listed(files) {
  freshHome()
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-encoded-")))
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(dir, name), text)
    addNever(join(dir, name))
  }
  const source = neverSource()
  source.add(dir)
  source.refresh()
  return source
}
const b64 = (data) => Buffer.from(data).toString("base64")
const url = (data) => Buffer.from(data).toString("base64url")
const hex = (data) => Buffer.from(data).toString("hex")
const wrap = (text, width, end = "\n") => text.match(new RegExp(`.{1,${width}}`, "g")).join(end)
/** As `od -An -tx1` and `xxd` print bytes */
const od = (data) => wrap(hex(data), 32).split("\n").map((l) => ` ${l.match(/../g).join(" ")}`).join("\n")
const xxd = (data) => wrap(hex(data), 32).split("\n").map((l, i) => `${(i * 16).toString(16).padStart(8, "0")}: ${l.match(/.{1,4}/g).join(" ")}  ................`).join("\n")

/** Nothing of the encoded text stays: no run of 24 characters of it */
const gone = (out, encoded, label) => {
  assert.match(out, /\[not sent: on your never-send list\]/, label)
  const flat = out.replace(/\s|\\n/g, "")
  const whole = encoded.replace(/\s|\\n/g, "")
  for (let i = 0; i + 24 <= whole.length; i += 7) assert.ok(!flat.includes(whole.slice(i, i + 24)), `${label}: ${whole.slice(i, i + 24)} got through`)
}

test("F4-11a: base64, base64url and hex of a listed file, wrapped, inside JSON and printed by od or xxd", () => {
  const source = listed({ "plan.md": PLAN })
  const forms = {
    base64: b64(PLAN),
    "base64 wrapped": wrap(b64(PLAN), 76),
    "base64 wrapped in JSON": JSON.stringify({ output: wrap(b64(PLAN), 64) }),
    "base64 with Windows ends": wrap(b64(PLAN), 76, "\r\n"),
    base64url: url(PLAN),
    hex: hex(PLAN),
    "upper-case hex": hex(PLAN).toUpperCase(),
    "hex wrapped": wrap(hex(PLAN), 60),
    "od -tx1": od(PLAN),
    xxd: xxd(PLAN),
  }
  for (const [label, encoded] of Object.entries(forms)) {
    const out = source.hide(`$ encode plan.md\n${encoded}\ndone`)
    if (label === "od -tx1" || label === "xxd") assert.ok(out.includes(NOT_SENT) && !out.includes(label === "xxd" ? hex(PLAN).slice(0, 4) + " " + hex(PLAN).slice(4, 8) : od(PLAN).split("\n")[2]), `${label}: ${out.slice(0, 200)}`)
    else gone(out, label.startsWith("upper") ? hex(PLAN).toUpperCase() : label.startsWith("hex") ? hex(PLAN) : label === "base64url" ? url(PLAN) : b64(PLAN), label)
    assert.match(out, /done/)
  }
  // All three alignments: what starts at any byte, and a part of a file, as `tail -c +2 | base64` or `head -c 200` give
  for (const from of [1, 2, 3, 100, 101, 102]) gone(source.hide(b64(Buffer.from(PLAN).subarray(from, from + 200))), b64(Buffer.from(PLAN).subarray(from, from + 180)), `from byte ${from}`)
})

test("F4-11b: split over two calls, each part is taken out; a short file and a Windows file too", () => {
  const source = listed({ "plan.md": PLAN, ".env": ENV, "win.txt": "the Windows file's first line\r\nits second line, kept from models\r\n" })
  const whole = b64(PLAN)
  for (const cut of [101, 102, 103, 104]) for (const part of [whole.slice(0, cut), whole.slice(cut)]) gone(source.hide(part), part, `split at ${cut}`)
  assert.equal(source.hide(b64(ENV)), NOT_SENT)
  assert.equal(source.hide(hex(ENV)), NOT_SENT)
  assert.equal(source.hide(b64(ENV.trim())), NOT_SENT)
  assert.match(source.hide(b64("the Windows file's first line\r\nits second line, kept from models\r\n")), /never-send/)
})

test("F4-11c: other encoded text stays as it was, and compression still isn't caught", async () => {
  const source = listed({ "plan.md": PLAN })
  const other = `${b64("an unrelated file with nothing of the plan in it at all, only other words")}\n${hex(randomBytes(200))}\n${wrap(randomBytes(600).toString("base64"), 76)}\n${b64(" ".repeat(90))} ${b64(Buffer.alloc(90))}`
  assert.equal(source.hide(other), other)
  const { gzipSync } = await import("node:zlib")
  const packedUp = gzipSync(PLAN).toString("base64")
  assert.equal(source.hide(packedUp), packedUp, "said on the page: compression and encryption get through here; the sandbox is the wall")
  // Real `base64` output, where the program is there
  if (process.platform !== "win32") {
    const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-b64-")))
    writeFileSync(join(dir, "plan.md"), PLAN)
    const printed = execFileSync("base64", ["-i", join(dir, "plan.md")], { encoding: "utf8" })
    gone(source.hide(printed), printed, "the base64 program")
  }
})

// The target is 50 ms on a computer that is doing nothing else: run this file alone and read the times it prints.
// Beside the rest of the suite a scan takes up to three times that, so what fails here is a real slowdown.
test("F4-11d: a megabyte is still quick to look through", (t) => {
  const hide = withholder([Array.from({ length: 2000 }, (_, i) => `const value${i} = compute(${i}, "secret line ${i}")`).join("\n")])
  const texts = { prose: "The quick brown fox jumps over the lazy dog and runs away.\n".repeat(17_700), base64: randomBytes(786_000).toString("base64"), hex: randomBytes(524_000).toString("hex") }
  for (const [name, text] of Object.entries(texts)) {
    const times = Array.from({ length: 5 }, () => {
      const started = performance.now()
      assert.equal(hide(text), text)
      return performance.now() - started
    })
    t.diagnostic(`${name}: ${Math.min(...times).toFixed(1)} ms`)
    assert.ok(Math.min(...times) < 300, `${name}: ${Math.min(...times).toFixed(1)} ms`)
  }
})
