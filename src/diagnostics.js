import { createHash } from "node:crypto"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative, resolve, sep } from "node:path"

import { kriyaHome, writeAtomic } from "./paths.js"
import { canonicalPath, projectRoot } from "./skill-switches.js"

// Diagnostics after edits (Harness 3.0 HX12, switch diagnostics; Kriya-Tavi
// docs/kriya-harness/upgrade_3.0/PERFORMANCE_ENGINE.md §6, REAUDIT HXR-10, spike HXS-8): after an
// edit or write, the project's own checker for that file's language, only when it is already
// installed in the project AND the person confirmed it for this project (`kriya diagnostics use` or
// the Context tab), because ESLint configs, cargo build scripts and mypy plugins run project code.
// Each run goes through the host's run (ctx.shell, the session's folder and sandbox policy), never
// in Read only, 20 s at most, one in flight per session (a newer edit aborts the older), and at most
// 1,500 characters of the changed file's diagnostics come back. Nothing is ever installed: no npx,
// no pip, no download; a checker that isn't there simply isn't offered.

export const BUDGET_MS = 20_000
export const MAX_CHARS = 1500
export const HEADING = "Diagnostics after this edit"

const q = (s, platform = process.platform) => (platform === "win32" ? `'${String(s).replace(/'/g, "''")}'` : `'${String(s).replace(/'/g, `'\\''`)}'`)
const callBin = (bin, args, platform = process.platform) => (platform === "win32" ? `& ${q(bin, platform)} ${args}` : `${q(bin, platform)} ${args}`)
const onPath = (bin) => spawnSync(process.platform === "win32" ? "where" : "which", [bin], { stdio: "ignore" }).status === 0
const has = (root, ...names) => names.some((n) => existsSync(join(root, n)))
const firstBin = (root, names, platform = process.platform) => {
  const candidates = platform === "win32" ? names.flatMap((n) => (/\.(?:cmd|exe|bat|ps1)$/i.test(n) ? [n] : [`${n}.cmd`, `${n}.exe`, n])) : names
  return candidates.map((n) => join(root, n)).find((p) => existsSync(p))
}
const rel = (root, file) => relative(root, canonicalPath(resolve(root, file))).split(sep).join("/")

/** The checkers this project already has, from its own files only; nothing is installed */
export function detectCheckers(cwd, { path = onPath, platform = process.platform } = {}) {
  const root = projectRoot(cwd)
  const out = []
  const tsc = firstBin(root, ["node_modules/.bin/tsc"], platform)
  if (tsc && has(root, "tsconfig.json")) {
    // Incremental, with the build info in the OS temp folder (allowed by the folder sandbox; HXR-10).
    // Not on Linux: bwrap's workspace-write mounts a fresh /tmp per command, so the build info never
    // survives, and the repository is no place for it. shortcut: also skipped when Linux runs unsandboxed;
    // pass the session's sandbox mode in if a plain `tsc --noEmit` proves too slow there.
    const info = join(tmpdir(), `kriya-tsc-${createHash("sha256").update(root).digest("hex").slice(0, 12)}.tsbuildinfo`)
    const incremental = platform === "linux" ? "" : ` --incremental --tsBuildInfoFile ${q(info, platform)}`
    out.push({ id: "tsc", label: "TypeScript (tsc --noEmit)", files: /\.[cm]?tsx?$/, scope: "file", command: () => callBin(tsc, `--noEmit${incremental} -p tsconfig.json --pretty false`, platform) })
  }
  const eslint = firstBin(root, ["node_modules/.bin/eslint"], platform)
  if (eslint && has(root, "eslint.config.js", "eslint.config.mjs", "eslint.config.cjs", "eslint.config.ts", ".eslintrc", ".eslintrc.js", ".eslintrc.cjs", ".eslintrc.json", ".eslintrc.yml", ".eslintrc.yaml"))
    out.push({ id: "eslint", label: "ESLint", files: /\.[cm]?[jt]sx?$/, scope: "file", command: (file) => callBin(eslint, `--format unix ${q(file, platform)}`, platform) })
  const pyright = firstBin(root, platform === "win32" ? ["node_modules/.bin/pyright", ".venv/Scripts/pyright", "venv/Scripts/pyright", ".venv/bin/pyright", "venv/bin/pyright"] : ["node_modules/.bin/pyright", ".venv/bin/pyright", "venv/bin/pyright"], platform)
  const mypy = firstBin(root, platform === "win32" ? [".venv/Scripts/mypy", "venv/Scripts/mypy", ".venv/bin/mypy", "venv/bin/mypy"] : [".venv/bin/mypy", "venv/bin/mypy"], platform)
  if (pyright) out.push({ id: "pyright", label: "Pyright", files: /\.pyi?$/, scope: "file", command: (file) => callBin(pyright, q(file, platform), platform) })
  else if (mypy) out.push({ id: "mypy", label: "mypy", files: /\.pyi?$/, scope: "file", command: (file) => callBin(mypy, `--no-error-summary --show-column-numbers ${q(file, platform)}`, platform) })
  if (has(root, "go.mod") && path("go")) out.push({ id: "go-vet", label: "go vet", files: /\.go$/, scope: "package", command: (file) => `go vet ./${dirname(file) === "." ? "" : `${dirname(file)}/`}` })
  if (has(root, "Cargo.toml") && path("cargo")) out.push({ id: "cargo-check", label: "cargo check", files: /\.rs$/, scope: "crate", command: () => "cargo check --message-format short --quiet" })
  return out
}

export const confirmedFile = (home = kriyaHome()) => join(home, "diagnostics.json")

const readConfirmed = (home) => {
  try {
    const v = JSON.parse(readFileSync(confirmedFile(home), "utf8"))
    return v && typeof v === "object" && !Array.isArray(v) ? v : {}
  } catch {
    return {}
  }
}

/** The checkers the person confirmed for this project */
export const confirmedCheckers = (cwd, home = kriyaHome()) => {
  const list = readConfirmed(home)[projectRoot(cwd)]
  return Array.isArray(list) ? list.filter((x) => typeof x === "string") : []
}

/** The person's confirmation (an empty list clears it); only their command or the Context tab calls this */
export function confirmChecker(cwd, ids, home = kriyaHome()) {
  const all = readConfirmed(home)
  const root = projectRoot(cwd)
  if (ids.length) all[root] = [...new Set(ids)]
  else delete all[root]
  const file = confirmedFile(home)
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  writeAtomic(file, JSON.stringify(all, null, 2))
  return all[root] ?? []
}

export function diagnosticsState(cwd, home = kriyaHome(), detect = detectCheckers) {
  return { detected: detect(cwd).map((c) => ({ id: c.id, label: c.label })), confirmed: confirmedCheckers(cwd, home) }
}

/** The lines of a checker's output about this file (package/crate checkers: lines naming any file under its folder), capped */
export function filterOutput(output, file, scope = "file") {
  const want = file.replace(/^\.\//, "")
  const folder = dirname(want)
  const lines = String(output ?? "")
    .replace(/\x1b\[[0-9;]*m/g, "")
    .split("\n")
    .map((l) => l.replace(/\\/g, "/"))
    .filter((l) => (scope === "file" ? l.includes(want) : l.includes(folder === "." ? "" : `${folder}/`) && /\.\w+:\d+/.test(l)))
  let text = lines.join("\n").trim()
  if (text.length > MAX_CHARS) text = `${text.slice(0, MAX_CHARS - 30)}\n… (more not shown)`
  return text
}

/**
 * tools/post-execute (diagnostics): the confirmed checkers for the changed file, through `host.run`.
 * @param {{ cwd: (exec: any) => Promise<string>, run: (command: string, exec: any, workdir: string, options: { timeoutMs: number, signal: AbortSignal }) => Promise<{ exitCode?: number, timedOut?: boolean, aborted?: boolean, output: string }>, readOnly: (exec: any) => boolean, note?: (exec: any, kind: "engine" | "skip", fields: any) => void, home?: string, detect?: typeof detectCheckers, now?: () => number }} host
 */
export function diagnosticsHook(host) {
  const inFlight = new Map()
  const skipped = new Map()
  const detect = host.detect ?? detectCheckers
  const now = host.now ?? Date.now
  const skipOnce = (exec, reason) => {
    const key = `${exec.agent?.session?.id}:${reason}`
    if (skipped.has(key)) return
    skipped.set(key, true)
    host.note?.(exec, "skip", { engine: "diagnostics", reason })
  }
  return async (exec, result, next) => {
    const decision = await next()
    const path = exec.arguments?.file_path
    if (decision.kind !== "accept" || result?.isError || !["write", "edit"].includes(exec.name) || typeof path !== "string" || !exec.agent) return decision
    if (host.readOnly(exec)) {
      skipOnce(exec, "read-only")
      return decision
    }
    const cwd = await host.cwd(exec)
    const root = projectRoot(cwd)
    const file = rel(root, path)
    if (file.startsWith("..")) return decision
    const matching = detect(cwd).filter((c) => c.files.test(file))
    if (!matching.length) return decision
    const confirmed = confirmedCheckers(cwd, host.home)
    const chosen = matching.filter((c) => confirmed.includes(c.id))
    if (!chosen.length) {
      skipOnce(exec, "unconfirmed")
      return decision
    }
    // One run in flight per session: a newer edit aborts the older one
    const session = String(exec.agent.session?.id ?? exec.agent.id)
    inFlight.get(session)?.abort()
    const stop = new AbortController()
    inFlight.set(session, stop)
    const started = now()
    const found = []
    try {
      for (const checker of chosen) {
        const left = BUDGET_MS - (now() - started)
        if (left <= 0 || stop.signal.aborted) break
        const signal = exec.signal ? AbortSignal.any([exec.signal, stop.signal]) : stop.signal
        let ran
        try {
          ran = await host.run(checker.command(file), exec, root, { timeoutMs: left, signal })
        } catch (e) {
          // A checker that throws never fails the write or edit that already succeeded
          if (e?.name === "AbortError" || signal.aborted) return decision
          host.note?.(exec, "skip", { engine: "diagnostics", reason: "checker failed to run", checker: checker.id })
          return decision
        }
        if (ran.aborted || stop.signal.aborted) {
          host.note?.(exec, "skip", { engine: "diagnostics", reason: "superseded by a newer edit", checker: checker.id })
          return decision
        }
        if (ran.timedOut) {
          host.note?.(exec, "skip", { engine: "diagnostics", reason: "20 s budget", checker: checker.id })
          continue
        }
        const text = filterOutput(ran.output, file, checker.scope)
        host.note?.(exec, "engine", { engine: "diagnostics", checker: checker.id, ms: now() - started, found: Boolean(text) })
        if (text) found.push(`${checker.label}:\n${text}`)
      }
    } finally {
      if (inFlight.get(session) === stop) inFlight.delete(session)
    }
    if (!found.length) return decision
    let body = found.join("\n\n")
    if (body.length > MAX_CHARS) body = `${body.slice(0, MAX_CHARS - 30)}\n… (more not shown)`
    const base = Object.hasOwn(decision, "content") ? decision.content : (result.content ?? [])
    return { ...decision, content: [...base, { type: "text", text: `${HEADING}:\n${body}` }] }
  }
}
