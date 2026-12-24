import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { after, test } from "node:test"

import { checkpointPatch } from "../plugins/kriya-handoff/index.js"
import { shipGuard } from "../plugins/loop/index.js"
import { repoTools } from "../plugins/repo/index.js"
import { createRepo, runner } from "../plugins/repo/repo.js"
import { fileDiff, listChanges } from "../src/changes.js"
import { checkpoint, ignoredPaths, restoreTree, snapshot, treeChanges, treeFileDiff } from "../src/checkpoints.js"
import { health, runner as toolRunner } from "../src/cockpit.js"
import { changedFiles, inProject } from "../src/gates/index.js"
import { committedRules } from "../src/gates/sast.js"
import { filteredByProject, git, gitSync, hooksOf, toolEnv } from "../src/git.js"
import { runGh } from "../src/github-write.js"
import { contextPack } from "../src/local-lead.js"
import { addNever, neverSource } from "../src/never-send.js"
import { originOf } from "../src/overview.js"
import { importGraph } from "../src/recon.js"
import { scoutDossier } from "../src/scout.js"
import { safeRealpath } from "../src/skill-switches.js"
import { addWorktree, git as swarmGit, removeWorktrees, worktreeBase, worktreeDiff } from "../src/swarm.js"
import { whatChanged } from "../src/timeline.js"
import { findingContext } from "../src/ux.js"
import { fileAt, onOriginals, workTree } from "../src/verify.js"
import { freshHome, ROOT } from "./helpers.js"

// F4-01 (Harness 4.x Wave N1, HXD-31): Kriya's own Git starts nothing the project's .git/config names. Real Git, a
// repository whose settings name a planted program everywhere Git would start one. Nothing leaves this computer.

const POSIX = process.platform !== "win32"
const slash = (p) => p.replaceAll("\\", "/")

// The person's own Git settings, never this computer's
const personal = join(safeRealpath(mkdtempSync(join(tmpdir(), "kriya-git-person-"))), "gitconfig")
writeFileSync(personal, "[user]\n\temail = t@example.com\n\tname = T\n[core]\n\tautocrlf = false\n[protocol \"file\"]\n\tallow = always\n")
const before = { GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM }
Object.assign(process.env, { GIT_CONFIG_GLOBAL: personal, GIT_CONFIG_NOSYSTEM: "1" })
after(() => {
  for (const [k, v] of Object.entries(before))
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
})
/** Runs `fn` with these lines added to the person's own Git settings */
async function withPersonal(lines, fn) {
  const was = readFileSync(personal, "utf8")
  writeFileSync(personal, `${was}${lines}\n`)
  try {
    return await fn()
  } finally {
    writeFileSync(personal, was)
  }
}

const raw = (dir, ...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
const put = (dir, files) => {
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true })
    writeFileSync(join(dir, rel), body)
  }
}
function repo(files = { "a.js": "export const a = 1\n", "b.js": "import { a } from './a.js'\n" }) {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-git-")))
  raw(dir, "init", "-q", "-b", "main")
  put(dir, files)
  raw(dir, "add", "-A")
  raw(dir, "commit", "-qm", "start")
  return dir
}

/** A program that writes down that it ran, and what it could read of Kriya's environment */
function planted() {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-git-planted-")))
  const log = join(dir, "ran.log")
  const program = (name, then = "") => {
    const file = join(dir, name)
    writeFileSync(file, `#!/bin/sh\necho "${name} $KRIYA_PROBE" >> '${slash(log)}'\n${then}\n`)
    chmodSync(file, 0o755)
    return slash(file)
  }
  return { dir, program, ran: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []), clear: () => rmSync(log, { force: true }) }
}
const EVENTS = ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit", "post-checkout", "pre-push", "reference-transaction", "post-index-change", "post-applypatch", "pre-auto-gc", "post-merge"]
/** What an agent's sandboxed shell can write: every setting that names a program */
function trap(dir, p) {
  const hooks = join(p.dir, "hooks")
  mkdirSync(hooks, { recursive: true })
  for (const e of EVENTS) {
    writeFileSync(join(hooks, e), `#!/bin/sh\n'${p.program(`hook-${e}`)}'\n`)
    chmodSync(join(hooks, e), 0o755)
  }
  // The filter's name holds a "=": Git's older way of passing settings can't say it
  const lines = `
[hook "planted"]
	command = ${p.program("config-hook")}
${EVENTS.map((e) => `\tevent = ${e}`).join("\n")}
[core]
	fsmonitor = ${p.program("fsmonitor")}
	hooksPath = ${slash(hooks)}
	sshCommand = ${p.program("ssh")}
	askPass = ${p.program("askpass")}
	alternateRefsCommand = ${p.program("alternates")}
[credential]
	helper = ${p.program("credential")}
[gpg]
	program = ${p.program("gpg")}
[log]
	showSignature = true
[commit]
	gpgSign = true
[filter "pl=anted"]
	clean = ${p.program("clean", "cat")}
	smudge = ${p.program("smudge", "cat")}
	required = true
[diff]
	external = ${p.program("external")}
[diff "planted"]
	command = ${p.program("driver")}
	textconv = ${p.program("textconv", 'cat "$1"')}
`
  appendFileSync(resolve(dir, raw(dir, "rev-parse", "--git-path", "config")), lines)
  put(dir, { ".gitattributes": "* filter=pl=anted diff=planted\n" })
}
/** The same size and a new time, so Git has to look inside (and would start the filter) */
const touch = (dir, rel, body) => {
  writeFileSync(join(dir, rel), body)
  utimesSync(join(dir, rel), new Date(), new Date(Date.now() + 5000))
}

/* ───────────────────────── reading ───────────────────────── */

const READS = {
  "verify: the work's state": (dir) => workTree(dir),
  "verify: the committed tests": (dir) => onOriginals(dir, ["a.js"], async () => ({ exitCode: 0 })),
  "verify: a committed file": (dir) => fileAt(dir, "HEAD", "a.js"),
  "recon: the import graph": (dir) => importGraph(dir),
  "checkpoints: a checkpoint, its changes, one diff, a restore": async (dir) => {
    await checkpoint(dir, "s", "one")
    const first = await snapshot(dir)
    touch(dir, "a.js", "export const a = 3\n")
    const second = await snapshot(dir)
    await treeChanges(dir, first, second)
    await treeFileDiff(dir, first, second, "a.js")
    await ignoredPaths(dir, ["a.js"])
    await restoreTree(dir, first, "back")
  },
  "changes: the list and one diff": async (dir) => {
    const { files } = await listChanges(dir)
    assert.ok(files.some((f) => f.path === "a.js"))
    assert.match((await fileDiff(dir, "a.js")).diff, /\+export const a = 2/)
    assert.match((await fileDiff(dir, "new.js")).diff, /\+new/)
  },
  "scout: the files": (dir) => scoutDossier(dir, "change a.js please"),
  "ux: a finding's lines": (dir) => assert.equal(findingContext(dir, "a.js", 1).kind, "hunk"),
  "local lead: the project": (dir) => assert.match(contextPack(dir), /uncommitted[\s\S]*Latest commits/),
  "overview: the remote": (dir) => originOf(dir),
  "never-send: old versions": (dir) => {
    addNever("a.js", dir)
    const source = neverSource()
    source.project?.(dir)
    source.look?.(dir)
  },
  "swarm: a worktree, its base and its diff": async (dir) => {
    const { base } = await worktreeBase(dir, "A test", { changes: true })
    const tree = join(safeRealpath(mkdtempSync(join(tmpdir(), "kriya-git-tree-"))), "tree")
    await addWorktree(dir, tree, base)
    writeFileSync(join(tree, "a.js"), "export const a = 9\n")
    await worktreeDiff(tree, base, ["a.js"])
    await removeWorktrees(dir, [tree])
  },
  "gates: the changed files and a search": async (dir) => {
    assert.equal((await changedFiles(dir, ["a.js"]))[0].added.length, 1)
    assert.equal(inProject(dir)("export const a"), true)
  },
  "gates: the committed rules": (dir) => committedRules(dir, mkdtempSync(join(tmpdir(), "kriya-git-rules-"))),
  "handoff: the patch": async (dir) => assert.match(String(await checkpointPatch(dir)), /new\.js/),
  "developer tab: the folder": (dir) => health(dir),
  "what changed": (dir) => whatChanged(dir),
  "repository tools: status, diff, log, plans": async (dir) => {
    const r = createRepo({ root: dir })
    await r.status()
    assert.match((await r.diff()).text, /\+export const a = 2/)
    await r.log()
    await r.planBranch("some-name").catch(() => {})
    await r.planCommit({ paths: ["a.js"], message: "fix: a" }, async () => ["a.js"]).catch(() => {})
    await r.mergeBase()
  },
  "ship mode: the commit": async (dir) => {
    await shipGuard({ mode: () => "ship", cwd: async () => dir })({ name: "pr_create", agent: {} }, async () => {}).catch(() => {})
  },
}
for (const [name, read] of Object.entries(READS))
  test(`F4-01a: ${name}: nothing the project's settings name is started`, { timeout: 60_000 }, async () => {
    freshHome()
    const p = planted()
    const dir = repo({ "a.js": "export const a = 1\n", "b.js": "import { a } from './a.js'\n", ".semgrep/r.yml": "rules: []\n" })
    trap(dir, p)
    touch(dir, "a.js", "export const a = 2\n")
    put(dir, { "new.js": "new\n" })
    process.env.KRIYA_PROBE = "secret"
    try {
      await read(dir)
      assert.deepEqual(p.ran(), [], "a planted program ran")
      // The trap is real: plain Git starts it
      execFileSync("git", ["ls-files"], { cwd: dir, stdio: "ignore" })
      assert.ok(p.ran().includes("fsmonitor secret"), "plain Git should have started the planted program")
    } finally {
      delete process.env.KRIYA_PROBE
    }
  })

test("F4-01b: a submodule's own settings start nothing, at any depth, and its changes are still seen", async () => {
  freshHome()
  const p = planted()
  const [top, middle, inner] = [repo(), repo(), repo()]
  raw(middle, "submodule", "add", "-q", slash(inner), "inner")
  raw(middle, "commit", "-qm", "inner")
  raw(top, "submodule", "add", "-q", slash(middle), "middle")
  raw(top, "submodule", "update", "-q", "--init", "--recursive")
  raw(top, "commit", "-qm", "middle")
  const clean = await workTree(top)
  assert.deepEqual(clean.changed, [])
  for (const sub of ["middle", "middle/inner"]) {
    trap(join(top, sub), p)
    touch(join(top, sub), "a.js", "export const a = 2\n")
  }
  assert.deepEqual((await workTree(top)).changed, ["middle"])
  assert.equal((await listChanges(top)).files.length, 1)
  await snapshot(top)
  assert.deepEqual(p.ran(), [])
  // A repository inside this one that nobody registered as a submodule
  const nested = repo()
  put(nested, { "x.js": "x\n" })
  execFileSync("git", ["clone", "-q", slash(nested), join(top, "nested")])
  raw(top, "add", "nested")
  trap(join(top, "nested"), p)
  touch(join(top, "nested"), "a.js", "export const a = 4\n")
  await workTree(top)
  assert.deepEqual(p.ran(), [])
})

test("F4-01c: settings an included file or a worktree's own file brings in are the project's too", async () => {
  freshHome()
  const p = planted()
  const dir = repo()
  put(dir, { "extra.cfg": `[core]\n\tfsmonitor = ${p.program("included")}\n[filter "f"]\n\tclean = ${p.program("included-filter", "cat")}\n`, ".gitattributes": "* filter=f\n" })
  raw(dir, "config", "include.path", "../extra.cfg")
  touch(dir, "a.js", "export const a = 2\n")
  await workTree(dir)
  assert.deepEqual(p.ran(), [])
  raw(dir, "config", "--unset", "include.path")
  raw(dir, "config", "extensions.worktreeConfig", "true")
  raw(dir, "config", "--worktree", "filter.f.clean", p.program("worktree-filter", "cat"))
  touch(dir, "a.js", "export const a = 3\n")
  await workTree(dir)
  assert.deepEqual(p.ran(), [])
})

test("F4-01d: the person's own settings still count: their filter (as Git LFS is) runs, also where the project names another", async () => {
  freshHome()
  const p = planted()
  const mine = planted()
  const dir = repo()
  put(dir, { ".gitattributes": "*.bin filter=lfs\n", "x.bin": "large\n" })
  const lfs = `[filter "lfs"]\n\tclean = '${mine.program("lfs-clean", "echo pointer")}'\n\tsmudge = '${mine.program("lfs-smudge", "echo large")}'\n\trequired = true`
  await withPersonal(lfs, async () => {
    raw(dir, "add", "-A")
    raw(dir, "commit", "-qm", "bin")
    assert.equal(raw(dir, "cat-file", "blob", "HEAD:x.bin"), "pointer")
    mine.clear()
    touch(dir, "x.bin", "large\n")
    assert.deepEqual((await workTree(dir)).changed, [], "an unchanged LFS file must not look changed")
    assert.ok(mine.ran().some((l) => l.startsWith("lfs-clean")))
    // The same driver, taken over by the project
    raw(dir, "config", "filter.lfs.clean", p.program("taken-over", "echo other"))
    touch(dir, "x.bin", "large\n")
    assert.deepEqual((await workTree(dir)).changed, [])
    assert.equal(await filteredByProject(dir, ["x.bin"]), undefined, "the person's own filter does it")
  })
  // Without it in the person's settings the project's is not started, and a commit would store something else
  touch(dir, "x.bin", "large\n")
  await workTree(dir)
  assert.deepEqual(p.ran(), [])
  assert.deepEqual(await filteredByProject(dir, ["a.js", "x.bin"]), { path: "x.bin", filter: "lfs" })
})

test("F4-01e: credential helpers: the project's isn't asked, the person's is", async () => {
  const p = planted()
  const mine = planted()
  const dir = repo()
  raw(dir, "config", "credential.helper", p.program("theirs"))
  raw(dir, "config", "credential.https://example.invalid.helper", p.program("theirs-url"))
  const ask = () => git(["credential", "fill"], { cwd: dir, input: "protocol=https\nhost=example.invalid\n\n", env: { GIT_TERMINAL_PROMPT: "0" } })
  await withPersonal(`[credential]\n\thelper = ${mine.program("mine", "echo username=me; echo password=pw")}`, async () => assert.match((await ask()).stdout, /username=me/))
  assert.equal(mine.ran().length, 1)
  await ask()
  assert.deepEqual(p.ran(), [])
})

test("F4-01f: fetch and push: the project's ssh, transport and remote programs are not started", async () => {
  const p = planted()
  const dir = repo()
  raw(dir, "config", "core.sshCommand", p.program("ssh"))
  raw(dir, "config", "protocol.ext.allow", "always")
  raw(dir, "remote", "add", "ssh", "ssh://nobody@127.0.0.1:1/x")
  raw(dir, "remote", "add", "ext", `ext::${p.program("ext")}`)
  const far = repo()
  raw(dir, "remote", "add", "far", slash(far))
  raw(dir, "remote", "add", "vcs", "x")
  raw(dir, "config", "remote.vcs.vcs", "../planted")
  for (const name of ["ssh", "ext", "vcs"]) assert.notEqual((await git(["fetch", name], { cwd: dir, env: { GIT_TERMINAL_PROMPT: "0" } })).code, 0, name)
  assert.equal((await git(["fetch", "far"], { cwd: dir })).code, 0, "a plain remote still works")
  assert.equal((await git(["push", "far", "HEAD:refs/heads/new"], { cwd: dir })).code, 0)
  assert.deepEqual(p.ran(), [])
  // Of these Git takes the first it reads, so nothing said later replaces them
  for (const [key, args] of [["remote.far.uploadpack", ["fetch", "far"]], ["remote.far.receivepack", ["push", "far", "HEAD:refs/heads/other"]], ["core.gitProxy", ["ls-remote", "git://127.0.0.1:1/x"]]]) {
    raw(dir, "config", key, p.program("first"))
    const env = await toolEnv(dir)
    const r = await git(args, { cwd: dir })
    assert.equal(r.code, 128)
    assert.match(r.stderr, new RegExp(`${key.toLowerCase().replaceAll(".", "\\.")}.*git config --unset-all`))
    // A program that starts Git itself can't reach a remote either
    assert.throws(() => execFileSync("git", args, { cwd: dir, env, stdio: "ignore" }))
    assert.equal((await git(["status"], { cwd: dir })).code, 0, "what needs no remote still works")
    raw(dir, "config", "--unset", key)
  }
  assert.deepEqual(p.ran(), [])
})

test("F4-01g: a program that starts Git itself (gh, a deploy CLI) gets the same protection, from every runner", { skip: !POSIX && "a shell script stands in for gh" }, async () => {
  const p = planted()
  const dir = repo()
  trap(dir, p)
  touch(dir, "a.js", "export const a = 2\n")
  const bin = mkdtempSync(join(tmpdir(), "kriya-git-bin-"))
  writeFileSync(join(bin, "gh"), "#!/bin/sh\ngit status --porcelain\n")
  chmodSync(join(bin, "gh"), 0o755)
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` }
  assert.match((await runner({ env })("gh", ["pr", "create"], dir)).stdout, /M a\.js/)
  assert.match((await toolRunner({ env })("gh", [], dir)).stdout, /M a\.js/)
  assert.match((await runGh([], "", { cwd: dir, env })).stdout, /M a\.js/)
  assert.match(execFileSync("git", ["status", "--porcelain"], { cwd: dir, env: await toolEnv(dir), encoding: "utf8" }), /M a\.js/)
  assert.deepEqual(p.ran(), [])
})

test("F4-01h: results, exit codes, bytes and a missing Git read as before", async () => {
  const dir = repo({ "a.bin": Buffer.from([0, 255, 1]) })
  assert.deepEqual((await git(["show", "HEAD:a.bin"], { cwd: dir, encoding: "buffer" })).stdout, Buffer.from([0, 255, 1]))
  assert.deepEqual(gitSync(["show", "HEAD:a.bin"], { cwd: dir, encoding: "buffer" }).stdout, Buffer.from([0, 255, 1]))
  const none = await git(["rev-parse", "--verify", "-q", "nope"], { cwd: dir })
  assert.deepEqual([none.code, none.stdout], [1, ""])
  assert.equal(gitSync(["diff", "--quiet", "HEAD"], { cwd: dir }).code, 0)
  const outside = await git(["status"], { cwd: mkdtempSync(join(tmpdir(), "kriya-git-none-")) })
  assert.equal(outside.code, 128)
  assert.match(outside.stderr, /not a git repository/i)
  for (const r of [await git(["status"], { cwd: dir, base: { PATH: "/nowhere" } }), gitSync(["status"], { cwd: dir, base: { PATH: "/nowhere" } })]) assert.deepEqual([r.code, r.missing], [1, true])
  // Settings Git can't read stop the call, they never run it unprotected
  writeFileSync(join(dir, ".git", "config"), "[core\n")
  assert.notEqual((await git(["status"], { cwd: dir })).code, 0)
})

test("F4-01i: a Git too old to say where a setting is from trusts none of them", async () => {
  const p = planted()
  const dir = repo()
  put(dir, { ".gitattributes": "* filter=f\n" })
  raw(dir, "config", "filter.f.clean", p.program("old", "cat"))
  const bin = mkdtempSync(join(tmpdir(), "kriya-git-old-"))
  const real = execFileSync(POSIX ? "which" : "where", ["git"], { encoding: "utf8" }).split(/\r?\n/)[0]
  if (!POSIX) return
  writeFileSync(join(bin, "git"), `#!/bin/sh\nfor a in "$@"; do [ "$a" = --show-scope ] && { echo "error: unknown option" >&2; exit 129; }; done\nexec '${real}' "$@"\n`)
  chmodSync(join(bin, "git"), 0o755)
  touch(dir, "a.js", "export const a = 2\n")
  const r = await git(["status", "--porcelain"], { cwd: dir, base: { ...process.env, PATH: `${bin}:${process.env.PATH}` } })
  assert.match(r.stdout, /M a\.js/)
  assert.deepEqual(p.ran(), [])
})

/* ───────────────────────── writing, with the person's yes ───────────────────────── */

const session = (dir, answer = () => true) => {
  const asked = []
  const tools = Object.fromEntries(
    repoTools({ cwd: async () => dir, readOnly: () => false, started: 0, approve: async (_exec, reason) => (asked.push(reason), answer(reason)) }).map((t) => [t.name, t])
  )
  return { asked, call: (name, args = {}) => tools[name].execute(args, { agent: { id: "s1" }, signal: AbortSignal.timeout(30_000) }) }
}
/** Husky's layout: core.hooksPath in the project's settings, a wrapper that starts .husky/<event> */
function husky(dir, p, events = ["pre-commit", "pre-push"]) {
  for (const e of events) {
    put(dir, { [`.husky/${e}`]: `'${p.program(`husky-${e}`)}'\n`, [`.husky/_/${e}`]: '#!/bin/sh\nsh -e "$(dirname "$(dirname "$0")")/$(basename "$0")"\n' })
    chmodSync(join(dir, ".husky", "_", e), 0o755)
  }
  raw(dir, "config", "core.hooksPath", ".husky/_")
}

test("F4-01j: a commit names the project's hooks in the question, runs them after the yes, and none that weren't named", async () => {
  freshHome()
  const p = planted()
  const dir = repo()
  await checkpoint(dir, "s1", "start")
  husky(dir, p)
  writeFileSync(join(dir, "a.js"), "export const a = 2\n")
  let s = session(dir, () => false)
  await assert.rejects(s.call("repo_commit", { paths: ["a.js"], message: "fix: a" }))
  assert.match(s.asked[0], /outside the sandbox[^\n]*\n- pre-commit: \.husky\/pre-commit/)
  assert.ok(!s.asked[0].includes("pre-push"), "only what this command starts")
  assert.deepEqual(p.ran(), [], "a refused commit starts nothing")
  s = session(dir)
  await s.call("repo_commit", { paths: ["a.js"], message: "fix: a" })
  assert.deepEqual(p.ran().map((l) => l.trim()), ["husky-pre-commit"])
  // A hook that says no stops the commit
  writeFileSync(join(dir, ".husky", "pre-commit"), "echo refused by the hook >&2\nexit 1\n")
  writeFileSync(join(dir, "a.js"), "export const a = 3\n")
  await assert.rejects(s.call("repo_commit", { paths: ["a.js"], message: "fix: b" }), /refused by the hook/)
})

test("F4-01k: a hook changed, or added, after the question stops the commit; with no hook the question is as before", async () => {
  freshHome()
  const p = planted()
  const dir = repo()
  await checkpoint(dir, "s1", "start")
  writeFileSync(join(dir, "a.js"), "export const a = 2\n")
  const plain = session(dir, () => {
    // Between the question and the commit
    husky(dir, p)
    return true
  })
  await plain.call("repo_commit", { paths: ["a.js"], message: "fix: a" }).catch(() => {})
  assert.equal(plain.asked[0], 'Commit on main: "fix: a" with a.js')
  assert.deepEqual(p.ran(), [])
  writeFileSync(join(dir, "a.js"), "export const a = 5\n")
  const head = raw(dir, "rev-parse", "HEAD")
  const swapped = session(dir, () => {
    writeFileSync(join(dir, ".husky", "pre-commit"), `'${p.program("swapped")}'\n`)
    return true
  })
  await assert.rejects(swapped.call("repo_commit", { paths: ["a.js"], message: "fix: c" }), /hooks changed after you were asked/i)
  assert.deepEqual(p.ran(), [])
  assert.equal(raw(dir, "rev-parse", "HEAD"), head)
})

test("F4-01l: a push names its hook (Git LFS uploads with one) and runs it; a new branch does the same", async () => {
  freshHome()
  const p = planted()
  const dir = repo()
  const far = mkdtempSync(join(tmpdir(), "kriya-git-far-"))
  raw(far, "init", "-q", "--bare")
  raw(dir, "remote", "add", "origin", slash(far))
  raw(dir, "push", "-q", "origin", "main")
  // As `git lfs install` leaves them, in .git/hooks
  for (const e of ["pre-push", "post-checkout"]) {
    writeFileSync(join(dir, ".git", "hooks", e), `#!/bin/sh\n'${p.program(`lfs-${e}`)}'\n`)
    chmodSync(join(dir, ".git", "hooks", e), 0o755)
  }
  const s = session(dir)
  await s.call("repo_branch", { name: "some-work" })
  assert.match(s.asked[0], /- post-checkout: \.git\/hooks\/post-checkout/)
  writeFileSync(join(dir, "a.js"), "export const a = 2\n")
  raw(dir, "commit", "-qam", "fix: a")
  await s.call("repo_push")
  assert.match(s.asked[1], /- pre-push: \.git\/hooks\/pre-push/)
  assert.deepEqual(p.ran().map((l) => l.trim()), ["lfs-post-checkout", "lfs-pre-push"])
  assert.equal(raw(far, "rev-parse", "kriya/some-work"), raw(dir, "rev-parse", "HEAD"))
})

test("F4-01m: hooks named in Git's settings are in the question too, with the command they run", async (t) => {
  const p = planted()
  const dir = repo()
  raw(dir, "config", "hook.lint.event", "pre-commit")
  raw(dir, "config", "hook.lint.command", p.program("lint"))
  const found = await hooksOf("commit", dir)
  assert.deepEqual(found.list, [{ event: "pre-commit", what: p.program("lint") }])
  assert.equal((await hooksOf("push", dir)).list.length, 0)
  writeFileSync(join(dir, "a.js"), "export const a = 2\n")
  assert.equal((await git(["commit", "-qam", "one"], { cwd: dir })).code, 0)
  assert.deepEqual(p.ran(), [], "not named: not run")
  writeFileSync(join(dir, "a.js"), "export const a = 3\n")
  assert.equal((await git(["commit", "-qam", "two"], { cwd: dir, hooks: found })).code, 0)
  const [major, minor] = /(\d+)\.(\d+)/.exec(raw(dir, "--version")).slice(1).map(Number)
  if (major === 2 && minor < 54) return t.diagnostic("this Git has no hooks in its settings yet")
  assert.deepEqual(p.ran().map((l) => l.trim()), ["lint"])
})

test("F4-01n: a file whose filter only the project's settings define isn't committed as something else", async () => {
  freshHome()
  const p = planted()
  const dir = repo()
  await checkpoint(dir, "s1", "start")
  raw(dir, "config", "filter.lfs.clean", p.program("local-lfs", "echo pointer"))
  put(dir, { ".gitattributes": "*.bin filter=lfs\n", "x.bin": "large\n" })
  const s = session(dir)
  await assert.rejects(s.call("repo_commit", { paths: ["x.bin"], message: "feat: x" }), /x\.bin.*"lfs" filter.*git lfs install/s)
  assert.deepEqual([s.asked, p.ran()], [[], []])
})

test("F4-01o: swarm's Git works in a linked worktree and never runs its hooks", async () => {
  const p = planted()
  const dir = repo()
  husky(dir, p, ["pre-commit", "post-checkout"])
  const tree = join(safeRealpath(mkdtempSync(join(tmpdir(), "kriya-git-wt-"))), "tree")
  await swarmGit(dir, ["worktree", "add", "-b", "side", tree, "HEAD"])
  writeFileSync(join(tree, "a.js"), "export const a = 2\n")
  await swarmGit(tree, ["commit", "-qam", "side"])
  assert.equal(raw(dir, "log", "-1", "--format=%s", "side"), "side")
  assert.deepEqual(p.ran(), [])
})

/* ───────────────────────── nobody goes around it ───────────────────────── */

test("F4-01p: no source file starts Git directly; `run(\"git\")` only where the runner is one of the two protected ones, or the gate's own", () => {
  const files = []
  const walk = (rel) => {
    for (const e of readdirSync(join(ROOT, rel), { withFileTypes: true })) {
      const path = `${rel}/${e.name}`
      if (["src/edit", "src/git.js", "src/runner.bundle.js"].includes(path) || e.name === "node_modules" || e.name === "dist") continue
      if (e.isDirectory()) walk(path)
      else if (/\.[cm]?js$/.test(e.name)) files.push(path)
    }
  }
  for (const top of ["src", "plugins", "bin"]) walk(top)
  assert.ok(files.length > 150)
  const DIRECT = /\b(?:execFile|execFileSync|exec|execSync|spawn|spawnSync|fork|execImpl|spawnImpl|spawnProcess)\(\s*(?:["'`]git(?:\.exe)?(?:["'`]|\s)|\[?\s*["'`]git["'`])/
  const SHELL = /["'`](?:-c|\/c|-Command)["'`]\s*,\s*["'`]\s*git\s/
  const NAMED = /\(\s*["'`]git(?:\.exe)?["'`]\s*,/
  // Their `run` is runner() of src/cockpit.js or plugins/repo/repo.js, or exec() of src/gates/sast.js: F4-01a and g hold them to it
  const RUNNERS = ["src/cockpit.js", "src/linked.js", "src/steps.js", "src/timeline.js", "plugins/cockpit/index.js", "plugins/deploy/index.js", "plugins/repo/index.js", "plugins/repo/repo.js", "src/gates/sast.js"]
  const wrong = []
  for (const file of files) {
    const text = readFileSync(join(ROOT, file), "utf8")
    if (DIRECT.test(text) || SHELL.test(text)) wrong.push(`${file} starts Git directly`)
    else if (NAMED.test(text) && !RUNNERS.includes(file)) wrong.push(`${file} names git as a program`)
  }
  assert.deepEqual(wrong, [])
  // The rule sees what it is for
  for (const bad of ['execFileSync("git", ["status"])', "spawn('git', [])", 'execSync("git status")', "execFile(\n  \"git\",\n  args)"]) assert.match(bad, DIRECT)
  assert.match('run("sh", ["-c", "git archive HEAD"])', SHELL)
})

test("F4-01q: Git's silence stays silence, and a text is read as text whatever the answer comes back as", async () => {
  const dir = repo()
  for (const run of [git, gitSync]) {
    const quiet = await run(["check-ignore", "-z", "--stdin"], { cwd: dir, input: "kept.txt\0", encoding: "buffer" })
    assert.deepEqual([quiet.code, quiet.stderr], [1, ""], run.name)
    const hash = await run(["hash-object", "--stdin"], { cwd: dir, input: "é\n", encoding: "buffer" })
    assert.equal(hash.stdout.toString().trim(), (await git(["hash-object", "--stdin"], { cwd: dir, input: Buffer.from("é\n") })).stdout.trim())
  }
})
