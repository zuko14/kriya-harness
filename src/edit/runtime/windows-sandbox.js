#!/usr/bin/env node
// Builds Kriya's AppContainer runner with Windows' own C# compiler in a fresh folder and runs its self-test
// on this PC (EQ-11): no network, only its grants, and its job kills what it started. Prints the stamp and
// exits 1 unless it proved isolation. Pass a chrome-headless-shell.exe path to also try Chrome inside it.
// Usage: node src/edit/runtime/windows-sandbox.js [chrome.exe]

import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

if (process.platform !== "win32") {
  console.log("skipped: the Windows sandbox check runs on Windows only")
  process.exit(0)
}

const { prepareRunner } = await import("../engine/windows.js")
const { runChild } = await import("./setup.js")
const home = mkdtempSync(join(tmpdir(), "kriya-sandbox-"))
const result = await prepareRunner({ home, run: runChild(home), chrome: process.argv[2] ?? null, force: true, log: (line) => console.log(line) })
console.log(JSON.stringify(result.stamp ?? result, null, 2))
if (!result.path) {
  console.error(`FAIL  ${result.missing}`)
  process.exit(1)
}
console.log(`ok    runner proved on this PC: ${result.path}${result.chrome ? " (Chrome too)" : ""}`)
