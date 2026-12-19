import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { promisify } from "node:util"

import { ROOT } from "./helpers.js"

// HXS-8 (Harness 3.0 HX0, PERFORMANCE_ENGINE §6): type-check feedback after an edit on
// a mid-size TypeScript project (1,500 generated files, about 30 lines each, chained imports): `tsc --noEmit
// --incremental` (buildinfo in the OS temp folder) cold and warm, against a tsserver
// client asked for one changed file's diagnostics. The harness installs nothing:
// TypeScript is the one a project already has, here the Kriya repository's beside this
// one or KRIYA_HX_TYPESCRIPT; without one the test is skipped and says so.

const run = promisify(execFile)
const FILES = 1500
const TS = process.env.KRIYA_HX_TYPESCRIPT ?? join(ROOT, "..", "Kriya-Tavi", "node_modules", "typescript")

function project() {
  const dir = mkdtempSync(join(tmpdir(), "kriya-hx-ts-"))
  mkdirSync(join(dir, "src"))
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, target: "es2022", module: "esnext", moduleResolution: "bundler", skipLibCheck: true, noEmit: true }, include: ["src"] }))
  for (let i = 0; i < FILES; i++) {
    const prev = i ? `import { make${i - 1}, type Shape${i - 1} } from "./m${i - 1}"\n` : ""
    writeFileSync(
      join(dir, "src", `m${i}.ts`),
      `${prev}export interface Shape${i} { id: number; name: string; tags: string[]; next?: ${i ? `Shape${i - 1}` : "null"} }\n` +
        `export function make${i}(id: number): Shape${i} { return { id, name: "n" + id, tags: [String(id)]${i ? `, next: make${i - 1}(id - 1)` : ""} } }\n` +
        `export const total${i} = (xs: Shape${i}[]) => xs.reduce((sum, x) => sum + x.id, 0)\n` +
        Array.from({ length: 8 }, (_, k) => `export function f${i}_${k}<T extends Shape${i}>(xs: T[], key: keyof T): Map<unknown, T[]> { const m = new Map<unknown, T[]>(); for (const x of xs) { const v = x[key]; m.set(v, [...(m.get(v) ?? []), x]) } return m }\n`).join(""),
    )
  }
  return dir
}

const ms = (start) => Math.round(performance.now() - start)

/** Diagnostics for one file from a tsserver session: open it, ask geterr, wait for semanticDiag. */
function serverDiagnostics(dir, file) {
  return new Promise((done, fail) => {
    const server = spawn(process.execPath, [join(TS, "lib", "tsserver.js"), "--disableAutomaticTypingAcquisition"], { cwd: dir })
    let buffer = ""
    const started = performance.now()
    const timer = setTimeout(() => {
      server.kill()
      fail(new Error("tsserver gave no diagnostics in 120 s"))
    }, 120_000)
    server.stdout.on("data", (chunk) => {
      buffer += chunk
      for (const line of buffer.split("\n")) {
        if (!line.startsWith("{")) continue
        const message = JSON.parse(line)
        if (message.event === "semanticDiag" && message.body.file === file) {
          clearTimeout(timer)
          server.kill()
          done({ ms: ms(started), errors: message.body.diagnostics.map((d) => d.text) })
        }
      }
      buffer = buffer.slice(buffer.lastIndexOf("\n") + 1)
    })
    const send = (seq, command, args) => server.stdin.write(`${JSON.stringify({ seq, type: "request", command, arguments: args })}\n`)
    send(1, "open", { file })
    send(2, "geterr", { files: [file], delay: 0 })
  })
}

test("HXS-8: tsc --incremental vs a tsserver client on a 1,500-file project", { timeout: 600_000, skip: !existsSync(join(TS, "lib", "tsc.js")) && `no TypeScript at ${TS}` }, async (t) => {
  const dir = project()
  const tsc = (info) => run(process.execPath, [join(TS, "lib", "tsc.js"), "--noEmit", "--incremental", "--tsBuildInfoFile", info, "-p", dir]).then(() => [], (error) => String(error.stdout).trim().split("\n").filter(Boolean))
  const info = join(mkdtempSync(join(tmpdir(), "kriya-hx-tsbuild-")), "hx.tsbuildinfo")
  let start = performance.now()
  assert.deepEqual(await tsc(info), [])
  const cold = ms(start)
  // An edit that breaks one file in the middle of the chain
  const edited = join(dir, "src", `m${FILES / 2}.ts`)
  writeFileSync(edited, `${`import { make${FILES / 2 - 1}, type Shape${FILES / 2 - 1} } from "./m${FILES / 2 - 1}"\n`}export interface Shape${FILES / 2} { id: number; name: string; tags: string[]; next?: Shape${FILES / 2 - 1} }\nexport function make${FILES / 2}(id: number): Shape${FILES / 2} { return { id, name: id, tags: [String(id)], next: make${FILES / 2 - 1}(id - 1) } }\nexport const total${FILES / 2} = (xs: Shape${FILES / 2}[]) => xs.reduce((sum, x) => sum + x.id, 0)\n`)
  start = performance.now()
  const warmErrors = await tsc(info)
  const warm = ms(start)
  assert.ok(warmErrors.some((e) => e.includes(`m${FILES / 2}.ts`) && e.includes("TS2322")), warmErrors.join("\n"))
  const server = await serverDiagnostics(dir, edited)
  assert.ok(server.errors.some((e) => /not assignable to type 'string'/.test(e)), server.errors.join("\n"))
  t.diagnostic(`HXS-8 timings (ms): tsc cold ${cold}, tsc warm after one edit ${warm}, tsserver cold start to one file's diagnostics ${server.ms}`)
  // The ceiling in PEAK_THRESHOLDS PT-DIAG-02 is p95 ≤ 5 s incremental with a 20 s hard cap: one sample here, not a p95
  assert.ok(warm < 20_000, `warm tsc took ${warm} ms`)
})
