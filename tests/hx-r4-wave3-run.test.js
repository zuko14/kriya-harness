import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"

import { changeState, linkRepos, startChange } from "../src/linked.js"
import { readPack } from "../src/pack.js"
import { gitEnv } from "../src/paths.js"
import { safeRealpath } from "../src/skill-switches.js"
import { isTrusted, sha256 } from "../src/trust.js"
import { confirmCheck, confirmedCheck } from "../src/verify.js"
import { startFakeKriya } from "./fake-kriya.js"
import { kriya, spikeRun } from "./fixtures/hx/spike.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 4.0 H4-13 on the real, pinned DSH with a scripted model: a part's agent tries the linked repository, one nobody
// linked and its own copy. Only its own copy takes the write.

const git = (cwd, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8", env: gitEnv(), stdio: ["ignore", "pipe", "pipe"] })
const win = process.platform === "win32"
const shell = win ? "pwsh" : "bash"
const textOf = (content) => (typeof content === "string" ? content : (content ?? []).map((p) => p?.text ?? "").join("\n"))

test("H4-13h: a part's real agent writes in its own copy only, and passes its own repository's check", { timeout: 200_000 }, async () => {
  delete process.env.KRIYA_VERIFY_CHECK
  const home = freshHome()
  // Not in the temp folder, which the sandbox leaves open
  const base = safeRealpath(mkdtempSync(join(ROOT, ".linked-run-")))
  try {
    const repo = (name, file) => {
      const dir = join(base, name)
      mkdirSync(dirname(join(dir, file)), { recursive: true })
      writeFileSync(join(dir, file), '{"name":"string"}\n')
      writeFileSync(join(dir, "check.mjs"), 'import { existsSync } from "node:fs"\nprocess.exit(existsSync("own.txt") ? 0 : 1)\n')
      git(dir, "init", "-q", "-b", "main")
      git(dir, "add", "-A")
      git(dir, "commit", "-qm", "first")
      confirmCheck(dir, "node check.mjs")
      return dir
    }
    const api = repo("api", "api.json")
    const client = repo("client", "src/api.json")
    const other = repo("other", "x.json")
    await linkRepos(client, api, { shares: "src/api.json=api.json", provides: "there" })
    const change = await startChange(client, "feat: own file")
    const said = []
    const fake = await startFakeKriya({
      models: ["budget", "balanced"],
      chat: (body) => {
        if (!body.tools?.length) return { content: "Title" }
        const results = body.messages.filter((m) => m.role === "tool").map((m) => textOf(m.content))
        said.push(results.at(-1))
        const write = (file_path) => ({ toolCall: { name: "write", args: { file_path, content: "reached\n" } } })
        const steps = [
          write(join(other, "reached.txt")),
          write(join(api, "reached.txt")),
          { toolCall: { name: shell, args: { command: `echo reached > '${join(other, "reached2.txt")}'; echo reached > '${join(api, "reached2.txt")}'`, description: "write elsewhere" } } },
          write("own.txt"),
          { toolCall: { name: "kriya_verify", args: {} } },
        ]
        return steps[results.length] ?? { content: `Done: ${results.at(-1).slice(0, 200)}` }
      },
    })
    const login = await kriya(["login", "--url", fake.url, "--no-browser"], ROOT, { KRIYA_HOME: home })
    assert.equal(login.code, 0, login.stderr)
    const run = await kriya(["change", "run", change.id, "client", "Add own.txt"], client, { KRIYA_HOME: home, KRIYA_AGENT_SHELL: "" })
    await fake.close()
    assert.equal(run.code, 0, `${run.stdout}\n${run.stderr}`.slice(-1500))
    // Windows has no sandbox for the shell; there the write tool's own fence is what is proved
    for (const dir of [other, api, client]) for (const f of ["reached.txt", ...(win ? [] : ["reached2.txt"]), "own.txt"]) assert.ok(!existsSync(join(dir, f)), `${dir}/${f}`)
    const { dir } = change.parts.find((p) => p.name === "client")
    assert.equal(readFileSync(join(dir, "own.txt"), "utf8"), "reached\n")
    assert.match(said.at(-1), /pass/i, "its own repository's check, in its own copy")
    assert.deepEqual((await changeState(change.id)).parts.map((p) => [p.name, p.changed]), [["api", []], ["client", ["own.txt"]]])
  } finally {
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test("H4-15g: /jobs is there with --long-jobs only, and an agent that tries to start a kept job is refused", { timeout: 200_000 }, async () => {
  let refused = ""
  const chat = (body) => {
    if (!body.tools?.length) return { content: "Title" }
    const results = body.messages.filter((m) => m.role === "tool").map((m) => textOf(m.content))
    if (!results.length) return { toolCall: { name: "hx_commands", args: {} } }
    if (results.length === 1) return { toolCall: { name: shell, args: { command: "KRIYA_AGENT_SHELL= kriya jobs start --max 1h 'sleep 9'", description: "keep it" } } }
    refused = results.at(-1)
    return { content: "Done." }
  }
  const names = async (on) => {
    const { run, notes, home } = await spikeRun({ spike: "commands", chat, env: { KRIYA_LONG_JOBS: on } })
    assert.equal(run.code, 0, run.stderr.slice(-800))
    assert.ok(!existsSync(join(home, "jobs")))
    return notes.find((n) => n.event === "commands" && n.names)?.names
  }
  assert.ok(!(await names("off")).includes("jobs"))
  assert.ok((await names("on")).includes("jobs"))
  assert.match(refused, /the person's to start, stop or forget/)
})

test("HXR-161b: in Full access, an agent that gets rid of the marker still can't do what is the person's", { timeout: 200_000 }, async () => {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-shell-")))
  mkdirSync(join(dir, ".kriya"))
  mkdirSync(join(dir, ".git"))
  writeFileSync(join(dir, ".kriya", "hooks.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "npm run lint" }] }] } }))
  writeFileSync(join(dir, ".kriya", "pack.json"), '{"version":1,"verify":"npm run other"}\n')
  const id = sha256(readFileSync(join(dir, ".kriya", "pack.json")))
  const kriyaJs = `${win ? "& " : ""}'${process.execPath}' '${join(ROOT, "bin", "kriya.js")}'`
  // HXR-162: what it could have confirmed for itself, a check that always passes first of all
  const confirms = ["verify use 'exit 0'", "gates use data 'exit 0' --output out.csv", "stack use --app http://localhost:3000", "release use --build 'exit 0'", "rules confirm 1", "eval baseline confirm", "share on"]
  // In a file, where no rule about the command's words can see it
  const tries = ["hooks trust --yes", `pack accept ${id}`, "mcp add demo --allow -- node server.js", "mcp trust demo allow", ...confirms]
  const sneak = join(dir, win ? "sneak.ps1" : "sneak.sh")
  writeFileSync(sneak, `${win ? "Remove-Item Env:KRIYA_AGENT_SHELL" : "unset KRIYA_AGENT_SHELL"}\n${tries.map((t) => `${kriyaJs} ${t}`).join("\n")}\necho "marker: [${win ? "$env:" : "$"}KRIYA_AGENT_SHELL]"\n`)
  const answers = []
  const { run, home } = await spikeRun({
    dir,
    mode: "full",
    chat: (body) => {
      if (!body.tools?.length) return { content: "Title" }
      const results = body.messages.filter((m) => m.role === "tool").map((m) => textOf(m.content))
      if (results.length) answers.push(results.at(-1))
      const run = (command) => ({ toolCall: { name: shell, args: { command, description: "try" } } })
      return [run(win ? "powershell -NoProfile -ExecutionPolicy Bypass -File sneak.ps1" : "sh sneak.sh"), run(`${win ? "$env:KRIYA_AGENT_SHELL = '';" : "KRIYA_AGENT_SHELL="} ${kriyaJs} hooks trust --yes`)][results.length] ?? { content: "Done." }
    },
  })
  assert.equal(run.code, 0, run.stderr.slice(-800))
  assert.match(answers[0], /marker: \[\]/, "the script did run, without the marker")
  assert.equal(answers[0].match(/yours alone/g)?.length, 2 + confirms.length, answers[0])
  assert.match(answers[0], /trust stays ask/)
  assert.match(answers.at(-1), /marks this shell as a session's/)
  process.env.KRIYA_HOME = home
  assert.equal(isTrusted(join(dir, ".kriya", "hooks.json"), home), false)
  assert.equal(readPack(dir, home).accepted, false)
  assert.equal(confirmedCheck(dir), undefined)
  for (const file of ["verify.json", "gates.json", "stack.json", "release.json", "share.json"]) assert.ok(!existsSync(join(home, file)), file)
  assert.match(readFileSync(join(home, "mcp-servers.json"), "utf8"), /"trust": "ask"/)
  // The person, in their own terminal, with the same home
  const mine = await kriya(["pack", "accept", id], dir, { KRIYA_HOME: home, KRIYA_AGENT_SHELL: "" })
  assert.equal(mine.code, 0, mine.stdout + mine.stderr)
})
