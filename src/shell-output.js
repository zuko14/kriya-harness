import { readFileSync, statSync } from "node:fs"
import { isAbsolute, relative, resolve } from "node:path"

import { MAX_READ_LINES, readPage } from "./recon.js"
import { safeRealpath } from "./skill-switches.js"
import { detectRunner, parseFailures, RUNNERS, saveFull } from "./test-shape.js"

// Shell output follows the read rules (Harness 4.x H4-23, switch context-engine; Kriya-Tavi
// docs/kriya-harness/upgrade_4.0/FEATURES_NEXT.md): what a command that succeeded printed, shortened by code before
// the model first sees it. One project file is paged as `read` pages it, a passing test run is its counts and last
// lines, a linter's repeated message is one line with its places, anything else over 8,000 characters keeps its two
// ends and whatever warns in between. The whole text is saved and its path given. The caller hands over text that
// keyguard's filters have cleaned: a value cut in two would no longer be recognised, and a file keeps what it is given.
// A command that isn't plainly one of these goes by the last rule: a wrong guess would hide what was really printed.

export const MAX_PLAIN = 8000
const HEAD = 3000
const TAIL = 1500
const KEPT_LINES = 40
const KEPT_CHARS = 200
// A run or a report shorter than this isn't worth a file of its own
const WORTH = 2000
// As DSH's `read`: longer lines are cut there, and more bytes don't fit one page
const LINE_CHARS = 2000
const PAGE_CHARS = 50 * 1024
const MAX_FILE = 5 * 1024 * 1024

const linesOf = (text) => {
  const lines = text.replace(/\r\n/g, "\n").split("\n")
  if (lines.at(-1) === "") lines.pop()
  return lines
}

/* ───────────────────────────── a printed file ───────────────────────────── */

/** The words of one simple command, or undefined: anything a shell would act on (pipes, variables, globs, comments) says no */
function words(command, tool) {
  const bare = tool === "pwsh" ? /[^\s'"|&;<>(){}$`*?[\]~#,@]+/ : /[^\s'"|&;<>(){}$`*?[\]~#\\]+/
  const quoted = tool === "pwsh" ? /'([^']*)'|"([^"$`]*)"/ : /'([^']*)'|"([^"$`\\]*)"/
  const word = new RegExp(`[ \\t]*(?:${quoted.source}|(${bare.source}))(?=[ \\t]|$)`, "y")
  const text = String(command ?? "").trim()
  const out = []
  while (word.lastIndex < text.length) {
    const m = word.exec(text)
    if (!m) return undefined
    out.push(m[1] ?? m[2] ?? m[3])
  }
  return out
}

const number = (text) => (/^\d{1,7}$/.test(text ?? "") ? Number(text) : undefined)

/** Which file a command prints, and from where to where: `last` counts from the end */
function asked(command, tool) {
  const [name, ...args] = words(command, tool) ?? []
  if (tool === "pwsh") {
    if (!/^(?:cat|gc|type|get-content)$/i.test(name ?? "")) return undefined
    const found = { from: 1 }
    for (let i = 0; i < args.length; i++) {
      const flag = args[i].toLowerCase()
      if (["-totalcount", "-head", "-first", "-tail", "-last"].includes(flag)) {
        const n = number(args[++i])
        if (!n || found.to || found.last) return undefined
        found[/tail|last/.test(flag) ? "last" : "to"] = n
      } else if (["-path", "-literalpath"].includes(flag) && found.file === undefined) found.file = args[++i]
      else if (flag.startsWith("-") || found.file !== undefined) return undefined
      else found.file = args[i]
    }
    return found.file && found
  }
  const file = args.at(-1)
  if (!file || file.startsWith("-")) return undefined
  if (name === "cat") return args.length === 1 ? { file, from: 1 } : undefined
  if (name === "sed") {
    const range = args.length === 3 && args[0] === "-n" && /^(\d{1,7})(?:,(\d{1,7}|\$))?p$/.exec(args[1])
    return range ? { file, from: Number(range[1]), to: range[2] === "$" ? undefined : Number(range[2] ?? range[1]) } : undefined
  }
  if (name !== "head" && name !== "tail") return undefined
  const count = args.length === 1 ? "10" : args.length === 2 ? /^-n?(\+?\d+)$/.exec(args[0])?.[1] : args.length === 3 && args[0] === "-n" ? args[1] : undefined
  if (name === "tail" && /^\+\d{1,7}$/.test(count ?? "")) return { file, from: Math.max(1, Number(count)) }
  const n = number(count)
  return n ? { file, from: 1, [name === "tail" ? "last" : "to"]: n } : undefined
}

/**
 * The project file a command printed, and which of its lines. Only when what was printed is exactly those lines of the
 * file as it is now, so a command read wrongly is never taken for one.
 * @returns {{ path: string, offset: number, lines: string[], totalLines: number } | undefined}
 */
export function printedFile({ tool, command, cwd, root, stdout }) {
  const want = asked(command, tool)
  if (!want || !stdout) return undefined
  try {
    const path = resolve(cwd, want.file)
    const inside = relative(safeRealpath(root), safeRealpath(path))
    const stat = statSync(path)
    // Not a pipe or a device: opening one would wait for ever
    if (/^\.\.(?:[\\/]|$)/.test(inside) || isAbsolute(inside) || !stat.isFile() || stat.size > MAX_FILE) return undefined
    const text = readFileSync(path, "utf8")
    if (/[\0\ufffd]/.test(text)) return undefined
    const all = linesOf(text)
    const from = want.last ? Math.max(1, all.length - want.last + 1) : want.from
    const lines = all.slice(from - 1, want.to ?? all.length)
    if (!lines.length || lines.some((l) => l.length > LINE_CHARS) || lines.join("\n") !== linesOf(stdout).join("\n")) return undefined
    return { path, offset: from, lines, totalLines: all.length }
  } catch {
    // Gone, a folder or not readable: then it isn't a printed file
    return undefined
  }
}

/* ───────────────────────────── the other three ───────────────────────────── */

/** One command: no pipe, redirect or second one. What stands in quotes is an argument, unless the shell runs it */
const alone = (command) => {
  const text = String(command ?? "").trim().replace(/'[^']*'/g, "''")
  return !/\$\(|`/.test(text) && !/[|&;<>\n]/.test(text.replace(/"(?:[^"\\]|\\.)*"/g, '""'))
}

const WARNS = /warn|error|deprecat/i
// DSH's own marks: where stderr begins, and that something is missing
const MARK = /^\[(?:stderr\]|output truncated|some output was dropped|sandbox:)/

/** The lines between two ends that must not go unseen, errors before warnings, and how many are left out */
function between(lines) {
  const loud = lines.map((text, i) => ({ text, i, rank: MARK.test(text) ? 0 : /error/i.test(text) ? 1 : WARNS.test(text) ? 2 : 3 })).filter((l) => l.rank < 3)
  const kept = loud.toSorted((a, b) => a.rank - b.rank || a.i - b.i).slice(0, KEPT_LINES).sort((a, b) => a.i - b.i)
  const clip = (text) => {
    const at = text.length > KEPT_CHARS ? Math.max(0, Math.min(text.search(WARNS) - 60, text.length - KEPT_CHARS)) : 0
    return text.length > KEPT_CHARS ? `${at ? "…" : ""}${text.slice(at, at + KEPT_CHARS)}…` : text
  }
  const says = kept.length < loud.length ? `; below, the first ${KEPT_LINES} of ${loud.length} that say error, warn or deprecated` : kept.length ? `; those that say error, warn or deprecated are below` : ""
  return { left: lines.length - kept.length, says, kept: kept.map((l) => clip(l.text)) }
}

/** Both ends of a long text, and what warns in the middle */
function ends(text, note) {
  // Whole lines where there are any near the cut
  const first = text.lastIndexOf("\n", HEAD) > HEAD / 2 ? text.lastIndexOf("\n", HEAD) : HEAD
  const from = text.length - TAIL
  const last = text.indexOf("\n", from) >= 0 && text.indexOf("\n", from) < from + TAIL / 2 ? text.indexOf("\n", from) + 1 : from
  const { left, says, kept } = between(text.slice(first, last).replace(/^\n|\n$/g, "").split("\n"))
  return [text.slice(0, first), `… (${left} lines left out${says}. ${note})`, ...kept, text.slice(last)].join("\n")
}

const RUNS = /^(?:\w+=\S*\s+)*(?:npx|npm|pnpm|yarn|bunx?|node|deno|vitest|jest|pytest|python\d?|uv|poetry|go|cargo|make|just|dotnet|php|(?:\.\/)?vendor\/bin\/phpunit|phpunit|bundle|rspec|(?:\.\/)?bin\/rspec|gradle|\.\/gradlew|mvn|\.\/mvnw)\b/
const PASSED = { node: /^(?:ℹ|#) pass (\d+)/gm, vitest: /^\s*Tests\s.*?(\d+) passed/gm, jest: /^Tests:.*?(\d+) passed/gm, pytest: /^=*.*?(\d+) passed.* in [\d.]+s/gm, cargo: /^test result: ok\. (\d+) passed/gm, dotnet: /^(?:Passed!\s+- Failed:\s+0, Passed:|Test summary: total: \d+, failed: 0, succeeded:)\s+(\d+)/gm, phpunit: /^OK \((\d+) tests?,/gm, rspec: /^(\d+) examples?, 0 failures/gm, maven: /^\[(?:INFO|WARNING)\] Tests run: (\d+), Failures: 0, Errors: 0, Skipped: \d+\s*$/gm }
// These count once for each crate, assembly or module; from any other, two sums are two runs
const EACH = new Set(["cargo", "dotnet", "maven"])

/** A passing run of a known runner: how many passed, and the end of what it printed */
function passingRun(command, text, note) {
  if (!RUNS.test(String(command).trim())) return undefined
  const runner = detectRunner(command, text)
  if (!runner) return undefined
  const plain = text.replace(/\x1b\[[0-9;]*m/g, "")
  const { failures, failed } = parseFailures(runner, plain)
  if (failures.length || failed) return undefined
  const packages = runner === "go" ? (plain.match(/^ok\s+\S+/gm) ?? []).length : 0
  const sums = [...plain.matchAll(PASSED[runner] ?? /$^/g)].map((m) => Number(m[1]))
  if (!packages && (!sums.length || (sums.length > 1 && !EACH.has(runner)))) return undefined
  const lines = linesOf(text)
  const { left, says, kept } = between(lines.slice(0, -12))
  return [`${RUNNERS[runner]}: ${packages ? `${packages} package${packages === 1 ? "" : "s"} ok` : `${sums.reduce((a, b) => a + b, 0)} passed`}, 0 failed (exit 0). ${note}`, `… (${left} lines left out${says})`, ...kept, ...lines.slice(-12).map((l) => l.slice(0, LINE_CHARS))].join("\n")
}

const LINTS = /^(?:\w+=\S*\s+)*(?:(?:npx|bunx|pnpm|yarn|uvx?|uv run|poetry run|python\d? -m)\s+)?(?:tsc|vue-tsc|eslint|stylelint|oxlint|biome|ruff|flake8|pylint|mypy|pyright|golangci-lint)\b|^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:lint|typecheck|type-check|check|tsc)\b/
const PLACE = /^((?:[A-Za-z]:)?[^\s:(][^:(]*\.\w+)(?:\((\d+),(\d+)\)|:(\d+)(?::(\d+))?):?\s+(.+)$/
const UNDER_FILE = /^\s+(\d+:\d+)\s+(.+)$/

/** A linter's lines with each repeated message once, followed by every place it stands */
function collapsed(command, text) {
  if (!LINTS.test(String(command).trim())) return undefined
  const rows = []
  const groups = new Map()
  let file
  for (const line of linesOf(text)) {
    const named = PLACE.exec(line)
    // ESLint's own form: the file on a line of its own, its places under it
    const under = !named && file && UNDER_FILE.exec(line)
    if (named || under) {
      const message = (named ? named[6] : under[2]).replace(/\s{2,}/g, "  ").trim()
      const place = { file: named ? named[1] : file.text, at: named ? [named[2] ?? named[4], named[3] ?? named[5]].filter(Boolean).join(":") : under[1] }
      if (under) file.used = true
      if (!groups.has(message)) rows.push({ message, places: groups.set(message, []).get(message), line: named ? line : undefined })
      groups.get(message).push(place)
      continue
    }
    file = /^\S.*\.\w+$/.test(line) ? { text: line } : undefined
    rows.push(file ?? { text: line })
  }
  if (![...groups.values()].some((p) => p.length > 1)) return undefined
  const byFile = (places) => [...Map.groupBy(places, (p) => p.file)].map(([name, at]) => `${name} ${at.map((p) => p.at).join(", ")}`).join("; ")
  return rows
    .filter((r) => !r.used)
    .map((r) => (r.message === undefined ? r.text : r.places.length === 1 ? (r.line ?? `${r.places[0].file}:${r.places[0].at}  ${r.message}`) : `${r.message} (${r.places.length}×): ${byFile(r.places)}`))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
}

/**
 * What the model gets for a shell command that succeeded, or undefined: as it was printed.
 * @param {{ tool: "bash" | "pwsh", command: string, cwd: string, root: string, session: string, home?: string,
 *   stdout?: string, truncated?: boolean, text: string, max?: number,
 *   seen: (read: { path: string, offset: number, end: number, text: string }) => string | undefined }} run
 *   stdout: what the program printed, only compared with the file; text: the whole result with nothing hidden left in it;
 *   truncated: DSH kept only the end; max: lines in one page; seen: the already-read memory, which answers with its note
 */
export function shapeShell({ tool, command, cwd, root, session, home, stdout, truncated = false, text, max = MAX_READ_LINES, seen, repeat }) {
  let path
  const save = () => `Full output: ${(path ??= saveFull(session, text, home))}`
  const done = (shaped, kind) => (shaped && shaped.length < text.length ? { text: shaped, kind, path } : undefined)
  const file = truncated ? undefined : printedFile({ tool, command, cwd, root, stdout })
  const shown = file && linesOf(text)
  // A line taken out by a filter would give every later one a wrong number
  if (file && shown.length === file.lines.length && (shown.length > max || text.length <= MAX_PLAIN) && Math.min(text.length, shown.slice(0, max).join("\n").length) <= PAGE_CHARS) {
    const lines = file.lines.slice(0, max)
    const note = seen({ path: file.path, offset: file.offset, end: file.offset + lines.length - 1, text: lines.join("\n") })
    if (note) return done(note, "unchanged")
    const page = readPage({ path: file.path, offset: file.offset, totalLines: file.totalLines, lines: shown.map((l, i) => ({ number: file.offset + i, text: l })) }, max)
    return page && done(`${page}\n${save()}`, "file")
  }
  if (text.length > WORTH && !truncated && alone(command)) {
    const run = passingRun(command, text, "\0")
    if (run) return done(run.replace("\0", save()), "tests")
    const lint = collapsed(command, text)
    if (lint) return done(lint.length > MAX_PLAIN ? ends(lint, save()) : `${lint}\n${save()}`, "lint")
  }
  if (text.length <= MAX_PLAIN) return undefined
  // A shell command still executes every time. Only exact cleaned output can repeat.
  if (!truncated && repeat) {
    const saved = save()
    if (repeat({ path: "shell-output", text })) return done(`Identical to earlier shell output (exit 0). ${saved}`, "unchanged")
  }
  return done(ends(text, `${truncated ? "DSH had kept only the end of this output, so what stands above isn't its start. " : ""}${save()}`), "long")
}
