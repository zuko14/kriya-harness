import assert from "node:assert/strict"
import { existsSync, readFileSync, statSync } from "node:fs"
import { test } from "node:test"

import { devenvGuidance } from "../plugins/loop/index.js"
import { detaches, digest, GUIDANCE, launches, tally } from "../src/long-jobs.js"

// Session 1B: what a long command's output becomes for the agent (src/long-jobs.js, plugins/long-jobs)

const at = (s) => 1_700_000_000_000 + s * 1000
const job = (over = {}) => ({ id: "bash-1", kind: "bash", label: "npm run train", status: "running", startedAt: at(0), ...over })
/** Feeds text in uneven pieces, as a pump would */
const feed = (t, text, now = at(1), channel) => {
  for (let i = 0; i < text.length; i += 37) t.push(text.slice(i, i + 37), { now, channel })
  return t
}

test("HX1B-JOBS-01: a training run becomes elapsed time, progress and each metric's first, last and best", () => {
  const lines = Array.from({ length: 3000 }, (_, i) => `epoch ${1 + Math.floor(i / 300)}/10 step ${i}/3000 train_loss=${(3 - i / 1500).toFixed(3)} val_acc: ${(0.1 + i / 4000).toFixed(3)}`)
  const out = digest(feed(tally(), `${lines.join("\n")}\n`, at(700)), job(), { now: at(723), text: lines.join("\n") })
  assert.match(out, /bash-1 · running · 12m 3s · 3,000 lines/)
  assert.match(out, /last output 23s ago/)
  assert.match(out, /Progress: epoch 10\/10/)
  assert.match(out, /train_loss 3 → 1\.001 \(best 1\.001\)/)
  assert.match(out, /val_acc 0\.1 → 0\.85 \(best 0\.85\)/)
  assert.ok(out.length < 3500, String(out.length))
  assert.match(out, /\[status: running\]$/)
})

test("HX1B-JOBS-02: a failed build gives the exit code, the first errors with their line numbers, and a bounded tail", () => {
  const log = [...Array.from({ length: 5000 }, (_, i) => `[${i}/5000] Compiling unit ${i}`), "src/a.cpp:12:5: error: use of undeclared identifier 'x'", ...Array.from({ length: 200 }, (_, i) => `note ${i}`), "ninja: build stopped: subcommand failed."]
  const out = digest(feed(tally(), log.join("\n")), job({ status: "failed", detail: "exit code: 1", finishedAt: at(65), label: "ninja" }), { now: at(90), text: log.join("\n") })
  assert.match(out, /failed, exit code: 1 · took 1m 5s/)
  assert.match(out, /5001: src\/a\.cpp:12:5: error: use of undeclared identifier 'x'/)
  assert.match(out, /ninja: build stopped/)
  assert.ok(out.split("\n").length < 70)
  assert.ok(out.length < 6000)
  assert.match(out, /\[status: failed, exit code: 1\]$/)
})

test("HX1B-JOBS-03: progress bars, colours, split lines and both streams count as what a person would see", () => {
  const t = tally()
  feed(t, `\u001b[32mstart\u001b[0m\r\n${Array.from({ length: 500 }, (_, i) => `\r ${Math.floor(i / 5)}%|###| ${i}/500 [00:01<00:09, 12.5it/s]`).join("")}\n`)
  feed(t, "warning: slow disk\n", at(2), "stderr")
  feed(t, "done")
  const out = digest(t, job({ status: "completed", detail: "exit code: 0", finishedAt: at(9) }), { now: at(9), text: "x".repeat(9000) })
  assert.match(out, /· 4 lines/, "a bar drawn 500 times is one line")
  assert.match(out, /Progress: 99%/)
  assert.doesNotMatch(out, /\u001b|\r/)
})

test("HX1B-JOBS-04: a loss that became NaN and a silent job are said; quiet ones and good ones aren't blamed", () => {
  const bad = digest(feed(tally(), "step 1 loss: 2.1\nstep 2 loss: nan\n"), job(), { now: at(400), text: "y".repeat(9000) })
  assert.match(bad, /loss became NaN/)
  assert.match(bad, /No output for 6m/)
  const good = digest(feed(tally(), "0 errors, 12 warnings\nerror_rate=0.01\nNo errors found\nerrors: 0\n12 passed\nloss: 0.3\n"), job({ status: "completed", finishedAt: at(3) }), { now: at(900), text: "y".repeat(9000) })
  assert.doesNotMatch(good, /Errors|NaN|No output/)
  assert.match(good, /Tests: 12 passed/)
})

test("HX1B-JOBS-05: a short result keeps every word and gains one line; a subagent's report is never touched", async () => {
  const { postExecute } = await import("../src/long-jobs.js")
  const h = postExecute({ tallyOf: () => feed(tally(), "epoch 1/3 loss: 0.5\n"), now: () => at(60), keep: () => assert.fail("nothing left out, nothing to keep") })
  const call = async (name, value, content = [{ type: "text", text: "RAW" }]) => (await h({ name }, { value, content }, async () => ({ kind: "accept" }))).content
  const small = await call("job_output", { text: "epoch 1/3 loss: 0.5\n", job: job() }, [{ type: "text", text: "epoch 1/3 loss: 0.5\n[status: running]" }])
  assert.match(small[0].text, /^\[bash-1 · running · 1m 0s · 1 line.*\]\nepoch 1\/3 loss: 0\.5\n\[status: running\]$/)
  const report = "A finding.\n".repeat(2000)
  assert.equal(await call("job_output", { text: report, job: job({ kind: "subagent", id: "subagent-1" }) }), undefined)
  assert.equal(await call("read", { text: report }), undefined)
  assert.equal(await call("bash", { kind: "foreground", output: report }), undefined)
})

test("HX1B-JOBS-06: what the summary leaves out is kept in a private file, unless DSH already kept it", async () => {
  const { postExecute, logKeeper } = await import("../src/long-jobs.js")
  const keeper = logKeeper()
  const text = Array.from({ length: 900 }, (_, i) => `row ${i} ${"z".repeat(20)}`).join("\n")
  const run = (spillPaths) => postExecute({ tallyOf: () => feed(tally(), text), now: () => at(60), keep: keeper.keep, spillsOf: () => spillPaths })({ name: "job_output" }, { value: { text, job: job() }, content: [] }, async () => ({ kind: "accept" }))
  const path = /Full output: (.+)$/m.exec((await run([])).content[0].text)[1]
  assert.equal(readFileSync(path, "utf8"), text)
  if (process.platform !== "win32") assert.equal(statSync(path).mode & 0o777, 0o600)
  assert.match((await run(["/spill/out.log"])).content[0].text, /Full output: \/spill\/out\.log/)
  keeper.dispose()
  assert.ok(!existsSync(path), "gone with the session")
})

test("HX1B-JOBS-10: DSH calls a job that exited with an error completed; the agent is told it failed", async () => {
  const { postExecute } = await import("../src/long-jobs.js")
  const h = postExecute({ tallyOf: () => feed(tally(), "boom\n"), now: () => at(9), keep: () => "" })
  const of = async (detail) => (await h({ name: "job_output" }, { value: { text: "boom\n", job: job({ status: "completed", detail, finishedAt: at(5) }) }, content: [] }, async () => ({ kind: "accept" }))).content[0].text
  assert.match(await of("exit code: 2"), /^\[bash-1 · failed, exit code: 2 · took 5s.*\n\[status: failed, exit code: 2\]$/s)
  assert.match(await of("exit code: 0"), /^\[bash-1 · completed, exit code: 0/)
  const long = Array.from({ length: 100 }, (_, i) => `line ${i}`).join("\n")
  assert.match(digest(feed(tally(), long), job({ status: "completed", detail: "exit code: 2", finishedAt: at(5) }), { now: at(9), text: long }), /Last 40 of 100 new lines/)
})

test("HX1B-JOBS-11: output too fast to follow is counted from the complete file DSH keeps", async () => {
  const { postExecute, logKeeper } = await import("../src/long-jobs.js")
  const keeper = logKeeper()
  const full = `${Array.from({ length: 5000 }, (_, i) => `step ${i}/5000 loss=${5000 - i}`).join("\n")}\nerror: late\n`
  const spill = keeper.keep("spill", full)
  const t = tally()
  t.push("step 1/5000 loss=4999\n", { now: at(1) })
  t.push("error: late\n", { now: at(2), lossy: true })
  const h = postExecute({ tallyOf: () => t, now: () => at(9), keep: () => assert.fail("DSH kept it"), spillsOf: () => [spill] })
  const out = (await h({ name: "job_output" }, { value: { text: "x\n".repeat(3000), job: job({ status: "completed", detail: "exit code: 1", finishedAt: at(5) }) }, content: [] }, async () => ({ kind: "accept" }))).content[0].text
  assert.match(out, /· 5,001 lines/)
  assert.match(out, /loss 5000 → 1 \(best 1\)/)
  assert.match(out, /5001: error: late/)
  keeper.dispose()
})

test("HX1B-JOBS-07: a refused or failed call, and a decision another hook made, stay as they are", async () => {
  const { postExecute } = await import("../src/long-jobs.js")
  const h = postExecute({ tallyOf: () => tally(), now: () => at(1), keep: () => "" })
  const deny = { kind: "reject", reason: "no" }
  assert.equal(await h({ name: "job_output" }, { isError: true, content: [] }, async () => deny), deny)
  const accept = { kind: "accept" }
  assert.equal(await h({ name: "job_output" }, { isError: true, content: [{ type: "text", text: "unknown job" }] }, async () => accept), accept)
})

test("HX1B-JOBS-08: a command that detaches a process is refused with the way to do it; ordinary ones run", () => {
  for (const command of ["nohup python train.py &", "nohup ./x > log 2>&1 &", "setsid ./serve", "npm run dev & disown", "cd a && nohup make -j8 &", "python train.py > log.txt 2>&1 &", "npm run dev &\n"]) assert.ok(detaches(command), command)
  for (const command of ["npm test", "npm run build && npm test", "node server.js & sleep 2; curl localhost:3000; kill %1", 'echo "nohup & disown"', "grep -r nohup .", "cat nohup.out", "make 2>&1 | tee log", "a && b", "node s.js & PID=$!; sleep 1; kill $PID", "npm run dev & npm run api & wait", "git log --grep='setsid &'"]) assert.ok(!detaches(command), command)
})

test("LIVE-23: a command that starts an app outside the sandbox is seen; the word in a path, a string, a program or a text isn't", () => {
  for (const command of [
    "open -g -a Safari",
    "test -d dist || { open -g -a TextEdit 2>/dev/null && echo STARTING; }",
    "open -a Docker report.command",
    "open -g -a Docker; open notes.txt",
    "/usr/bin/open report.command",
    "osascript -e 'tell app \"Finder\" to quit'",
    "npm run build; xdg-open dist/index.html",
    "if [ -d dist ]; then open dist; fi",
    "launchctl submit -l x -- ./x",
    "systemctl --user start syncthing",
    "systemd-run --user ./serve",
    "FOO=1 open .",
  ])
    assert.ok(launches(command), command)
  for (const command of [
    // The devenv guidance has the agent start the container engine itself (owner, 2026-12-03)
    ...["darwin", "linux"].flatMap((os) => [...devenvGuidance(os).matchAll(/`((?:open|systemctl) [^`]+)`/g)].map((m) => m[1])),
    "docker info >/dev/null 2>&1 && echo UP || { open -g -a Docker 2>/dev/null && echo STARTING; }",
    "open -a OrbStack && sleep 20",
    "npm test",
    "grep -rn open src",
    "git log --grep 'open -a'",
    "gh pr list --state open",
    "cat open.txt && ./open-api.sh",
    "openssl version",
    "python3 -c 'open(\"a\").read()'",
    "python3 - <<'PY'\nopen('a.txt', 'w').write('x')\nopen = 1\nPY",
    "cat > README.md <<EOF\nTo see it,\nopen http://localhost:3000 in a browser\nEOF",
    "systemctl status docker",
    "launchctl list",
    "echo done # open the page",
  ])
    assert.equal(launches(command), false, command)
})

test("HX1B-JOBS-09: the guidance is short, and a very large log stays quick", () => {
  assert.ok(GUIDANCE.length <= 700, String(GUIDANCE.length))
  const t = tally()
  const chunk = `${"a".repeat(180)} step 12 ok\n`.repeat(400)
  // The processor time this work took, not the clock on the wall: that also counts every other test the machine runs meanwhile (HXR-257)
  const start = process.cpuUsage()
  for (let i = 0; i < 500; i++) t.push(chunk, { now: at(1) })
  t.push(`${"[1/".repeat(300_000)}\n`, { now: at(1) })
  digest(t, job(), { now: at(2), text: chunk })
  const { user, system } = process.cpuUsage(start)
  const ms = Math.round((user + system) / 1000)
  assert.ok(ms < 4000, `${ms} ms for ~38 MB`)
})

test("HX1B-JOBS-12: a gate's own long limit ends the command as timed out; the person's stop is still a stop", async () => {
  const { commandRunner } = await import("../plugins/loop/index.js")
  const specs = []
  // A shell that ends only when its signal says so, as DSH's does with onExpiry: "none"
  const shell = {
    resolve: (spec) => (specs.push(spec), spec),
    execute: async (spec) => ({
      result: () => new Promise((done) => spec.signal.addEventListener("abort", () => done({ exitCode: null, timedOut: false, aborted: true, stdout: { text: "so far" }, stderr: { text: "" } }), { once: true })),
    }),
  }
  const run = commandRunner({ shell, shellEnv: { collect: () => ({}) } }, undefined, 20)
  const exec = (signal) => ({ agent: { session: {} }, signal })
  const late = await run("make", exec(new AbortController().signal), "/w", { timeoutMs: 60 })
  assert.deepEqual([late.timedOut, late.aborted, late.output], [true, false, "so far"])
  assert.deepEqual([specs[0].onExpiry, specs[0].timeoutMs], ["none", 20], "never asks DSH for more than its cap")
  const person = new AbortController()
  setTimeout(() => person.abort(), 20)
  const stopped = await run("make", exec(person.signal), "/w", { timeoutMs: 5000 })
  assert.deepEqual([stopped.timedOut, stopped.aborted], [false, true])
  const short = run("make", exec(AbortSignal.timeout(10)), "/w")
  await short
  assert.equal(specs[2].onExpiry, undefined, "an ordinary check keeps DSH's own limit")
})

test("HX1B-JOBS-13: only an agent that can read a job is told about them; the bench's minimal arm gets nothing", async () => {
  const { apply } = await import("../plugins/long-jobs/index.js")
  const load = (env) => {
    const seen = { on: [] }
    apply({ jobs: { events: { subscribe: () => () => {} } }, effect: (f) => f(), on: (name) => seen.on.push(name), tools: { schemas: (agent) => agent.tools.map((name) => ({ name })) }, systemPrompt: { section: (s) => (seen.section = s) } }, undefined, env)
    return seen
  }
  const { section, on } = load({})
  assert.equal(section.text({ scope: { tools: ["bash", "job_output"] } }), GUIDANCE)
  assert.equal(section.text({ scope: { tools: ["read"] } }), "")
  assert.deepEqual(on, ["tools/post-execute", "tools/pre-execute"])
  assert.deepEqual(load({ KRIYA_MINIMAL: "on" }), { on: [] })
})
