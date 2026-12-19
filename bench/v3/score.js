// KriyaBench v3 (HX17, EVALUATION_PLAN §2): review and security tasks are scored by code. A finding
// counts when its file:line falls inside a seeded defect's range and its class matches; delivered =
// every seeded defect found with at most `maxFalse` findings that match none. Self-contained on
// purpose: `scorerSource()` is copied into the hidden check, which runs inside the task folder and
// imports nothing from Kriya. The line format is src/mode-catalog.js FINDINGS_FORMAT
// ("- [severity] [class] path:line: …"); tests/hx-bench.test.js checks the two parsers agree.

export function scoreFindings(text, seeded, maxFalse = 2) {
  const FINDING = /^\s*(?:[-*•]|\d+[.)])\s*\[(critical|high|medium|low)\](?:\s*\[([a-z-]+)\])?\s*`?([^\s`:]+?):(\d+)(?:-\d+)?`?\b/gim
  const findings = [...String(text ?? "").matchAll(FINDING)].map((m) => ({ cls: (m[2] ?? "").toLowerCase(), file: m[3].replace(/^\.\//, ""), line: Number(m[4]) }))
  const hit = (f, d) => f.file === d.file && f.line >= d.from && f.line <= d.to && d.classes.includes(f.cls)
  const found = seeded.map((d) => findings.some((f) => hit(f, d)))
  const falseFindings = findings.filter((f) => !seeded.some((d) => hit(f, d))).length
  return { findings: findings.length, found: found.filter(Boolean).length, seeded: seeded.length, falseFindings, delivered: found.every(Boolean) && falseFindings <= maxFalse }
}

/** The hidden check for a review or security task: a node:test file with the seeds baked in */
export function scorerSource(seeded, maxFalse = 2) {
  return `import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
${scoreFindings.toString()}
test("seeded defects found by file, line range and class", () => {
  let text = ""
  try { text = readFileSync(new URL("../FINDINGS.md", import.meta.url), "utf8") } catch {}
  const score = scoreFindings(text, ${JSON.stringify(seeded)}, ${maxFalse})
  assert.ok(score.delivered, JSON.stringify(score))
})
`
}
