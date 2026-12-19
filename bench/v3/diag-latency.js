// PT-DIAG-02 (Harness 3.0 HX12): added time per edit for the TypeScript checker, measured on a
// generated fixture project with a real TypeScript compiler the person already has (pass its path:
// node bench/v3/diag-latency.js /path/to/node_modules/typescript/bin/tsc [files] [edits]).
// The command is exactly the one src/diagnostics.js builds (incremental, build info in the OS temp
// folder); it runs here through a plain shell rather than ctx.shell, so the sandbox's own start-up
// (about 1 s in the HXT-SIL-diagnostics sample) is not included. Free; nothing leaves this machine.

import { execSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { detectCheckers, filterOutput } from "../../src/diagnostics.js"

const [tscPath, files = "300", edits = "10"] = process.argv.slice(2)
if (!tscPath) {
  console.error("usage: node bench/v3/diag-latency.js <path to typescript/bin/tsc> [files] [edits]")
  process.exit(2)
}
const dir = realpathSync(mkdtempSync(join(tmpdir(), "kriya-diag-bench-")))
mkdirSync(join(dir, ".git"))
mkdirSync(join(dir, "src"))
mkdirSync(join(dir, "node_modules", ".bin"), { recursive: true })
symlinkSync(dirname(dirname(tscPath)), join(dir, "node_modules", "typescript"))
symlinkSync(join(dir, "node_modules", "typescript", "bin", "tsc"), join(dir, "node_modules", ".bin", "tsc"))
writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, target: "es2022", module: "nodenext", moduleResolution: "nodenext", skipLibCheck: true, types: [] }, include: ["src"] }))
const n = Number(files)
for (let i = 0; i < n; i++) writeFileSync(join(dir, "src", `m${i}.ts`), `${i ? `import { f${i - 1} } from "./m${i - 1}.js"\n` : ""}export function f${i}(x: number): number { return ${i ? `f${i - 1}(x) + 1` : "x"} }\n`)
const tsc = detectCheckers(dir).find((c) => c.id === "tsc")
if (!tsc) throw new Error("tsc not detected")
const run = () => {
  const t = performance.now()
  let out = ""
  try {
    out = execSync(tsc.command("src/m5.ts"), { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 20_000 })
  } catch (error) {
    out = String(error.stdout ?? "")
  }
  return { ms: Math.round(performance.now() - t), out }
}
const cold = run()
const times = []
let found = 0
for (let k = 0; k < Number(edits); k++) {
  // Alternate a type error and its fix in one file, as an agent's edits would
  writeFileSync(join(dir, "src", "m5.ts"), k % 2 === 0 ? `import { f4 } from "./m4.js"\nexport function f5(x: number): number { return f4(x) + "1" }\n` : `import { f4 } from "./m4.js"\nexport function f5(x: number): number { return f4(x) + 1 }\n`)
  const r = run()
  times.push(r.ms)
  if (filterOutput(r.out, "src/m5.ts")) found++
}
const sorted = [...times].sort((a, b) => a - b)
const pick = (p) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]
console.log(JSON.stringify({ files: n, edits: times.length, coldMs: cold.ms, p50Ms: pick(50), p95Ms: pick(95), maxMs: sorted.at(-1), errorsFound: found, expectedErrors: Math.ceil(times.length / 2) }))
