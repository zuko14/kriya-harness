import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { runExits } from "../../../src/exit-checks.js"
import { freshHome } from "../../helpers.js"

// What the exit-check tests share (Harness 4.x H4-38): a real Git repository, the session's shell without DSH, one look

export const git = (dir, ...args) => {
  const r = spawnSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args], { cwd: dir, encoding: "utf8" })
  return { code: r.status, out: r.stdout.trim(), err: r.stderr }
}
export const put = (dir, files) => {
  for (const [rel, body] of Object.entries(files)) {
    if (body === null) rmSync(join(dir, rel), { force: true })
    else {
      mkdirSync(join(dir, rel, ".."), { recursive: true })
      writeFileSync(join(dir, rel), body)
    }
  }
}
export function repo(files, { commit = true } = {}) {
  freshHome()
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "kriya-n4-")))
  git(dir, "init", "-q", "-b", "main")
  put(dir, files)
  if (commit) (git(dir, "add", "-A"), git(dir, "commit", "-qm", "start"))
  return dir
}
/** The session's shell, without DSH; on Windows PowerShell, as DSH's is, since that is what Kriya quotes for */
export const run = async (command, workdir) => {
  const { NODE_TEST_CONTEXT: _outer, ...env } = process.env
  const r = spawnSync(command, { cwd: workdir, shell: process.platform === "win32" ? "powershell.exe" : true, encoding: "utf8", env })
  return { exitCode: r.status, timedOut: false, output: `${r.stdout}${r.stderr}` }
}
export const look = async (dir, names, start, more = {}) =>
  Object.fromEntries((await runExits(names, { cwd: dir, sessionId: "n4", start, text: "", request: "", asked: new Set(), offered: true, shell: new Set(), check: "pass", run: (command, limits) => run(command, limits?.workdir ?? dir), ...more })).map((r) => [r.name, r]))
