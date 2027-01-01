import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { syncBuiltinESMExports } from "node:module"
import { learnRuns, readNotes } from "../src/decisions.js"
import { noteFailure, proposeFromProgress, listRules } from "../src/rules.js"
import { projectKey } from "../src/runrecord.js"
import { readSwitches, switchesFile } from "../src/skill-switches.js"
import { confirmCheck, verifyStep, readProgress, writeProgress } from "../src/verify.js"
import { savePlan, stepLabel } from "../src/loop.js"
import { saveMilestones, bindPlan, syncMilestones, milestonesText } from "../src/milestones.js"
import { kriyaSkills } from "../plugins/kriya-tools/index.js"
import { WORK_MODES } from "../src/work.js"
import { activityRecorder } from "../src/activity-ledger.js"
import { dshArgs } from "../src/launch.js"
import * as lean from "../src/lean.js"
import * as web from "../src/web-search.js"
import * as expectations from "../src/expectations.js"
import * as progress from "../plugins/progress/index.js"
import { createLedger, readSent, MAX_FILE_BYTES } from "../src/egress.js"
import { capture } from "../src/decision-replay.js"
import { apiGate } from "../src/gates/api.js"
import { useStack } from "../src/stack.js"
import { verifyTool } from "../plugins/loop/index.js"

function setup(t) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), "proof-")))
  const cwd = join(dir, "project"), home = join(dir, "home")
  for (const path of [home, cwd]) fs.mkdirSync(path, { mode: 0o700 })
  const old = process.env.KRIYA_HOME
  process.env.KRIYA_HOME = home
  t.after(() => {
    if (old) process.env.KRIYA_HOME = old
    else delete process.env.KRIYA_HOME
    fs.rmSync(dir, { force: true, recursive: true })
  })
  return { home, cwd, sessionId: "wave" }
}
const pass = { exitCode: 0, timedOut: false, output: "" }
const fail = { step: "payroll", command: "npm test", kind: "type", status: "fail", excerpt: "TS2307 Cannot find module payroll", at: "2026-01-02" }
const ok = { ...fail, status: "pass", at: "2026-01-03" }
test("HXR-437 payroll replay and non-causal failures never infer fixes", t => {
  const { cwd } = setup(t)
  for (const extra of [{ onOriginals: true }, { weakened: ["a"] }, { kind: "environment" }, { kind: "not checked" }, { timedOut: true }, { exitCode: 127 }]) {
    const notes = readNotes(join(cwd, "notes"))
    notes.files["unrelated.js"] = { at: ok.at }
    const runs = [{ ...fail, ...extra }, ok]
    learnRuns(notes, runs)
    assert.ok(!notes.entries.some(e => e.fixed))
    assert.deepEqual(proposeFromProgress(cwd, { runs }), [])
  }
})
test("HXR-438 approval, red, targeted or a different command cannot establish a fix", t => {
  const { cwd } = setup(t)
  for (const extra of [{ approved: [{}] }, { red: true }, { scope: "targeted" }, { command: "lint" }]) {
    const runs = [fail, { ...ok, ...extra }, ok]
    const notes = readNotes(join(cwd, "notes"))
    learnRuns(notes, runs)
    assert.ok(!notes.entries.some(e => e.fixed))
    assert.deepEqual(proposeFromProgress(cwd, { runs }), [])
  }
})
test("HXR-439 damaged rules preserved in place", t => {
  const { cwd, home } = setup(t)
  fs.mkdirSync(join(home, "rules"))
  const file = join(home, "rules", projectKey(cwd) + ".json")
  for (const data of ['{"confirmed":[{"text":"keep"}]', '{"confirmed":[{"text":"keep"}],"proposed":null}']) {
    fs.writeFileSync(file, data)
    noteFailure(cwd, fail.command, fail)
    assert.equal(fs.readFileSync(file,"utf8"), data)
    assert.throws(() => listRules(cwd), /rules/i)
  }
})
test("HXR-440 immutable IDs handle tied timestamps, reverse completion and replay", async t => {
  const input = setup(t)
  confirmCheck(input.cwd, "npm test")
  for (const n of [5,5,1]) await verifyStep({ ...input, now: () => new Date(n), run: async () => ({ ...pass, exitCode: 1, output: "SyntaxError: !" }) })
  const { runs } = readProgress(input.cwd, input.sessionId)
  assert.equal(new Set(runs.map(r => r.runId)).size, 3)
  const notes = readNotes(join(input.cwd, "notes"))
  learnRuns(notes, runs)
  learnRuns(notes, runs.toReversed())
  assert.equal(notes.entries[0].count, 3)
})
test("HXR-441 Marathon alone reserves execution and final verification", () => {
  assert.deepEqual(Object.keys(WORK_MODES).filter(k => /reserve .*execution.*final verification/i.test(WORK_MODES[k].guidance)), ["marathon"])
})
test("HXR-442 standalone catalog keeps identity across refresh and compaction", async () => {
  const catalog = kriyaSkills({ shipped: () => [{ id: "a", keywords: [], version: 1 }] })
  const a = await catalog.list()
  assert.equal(a, await catalog.list())
})
test("HXR-443 large-window overlay respects threshold and overrides", t => {
  const { home } = setup(t)
  const active = (contextWindow, extra = {}) => dshArgs("test", [], { DSH_HOME: home, KRIYA_CONTEXT_ENGINE: "on", KRIYA_OWN_MODELS: JSON.stringify([{ id: "own-1", contextWindow }]), ...extra }).includes("--patch")
  assert.ok(active(524288))
  assert.ok(!active(524287))
  assert.ok(!active(524288, { KRIYA_COMPACT_CONTROLS: "on", KRIYA_COMPACT_RETAIN: ".2" }))
  assert.ok(!active(524288, { KRIYA_CONTEXT_ENGINE: "off" }))
  assert.ok(!active(524288, { KRIYA_OWN_MODELS: "bad" }))
})
test("HXR-444 request schemas, Marathon pre-plan steps, catalog and compaction deltas", async () => {
  const rows = []
  const recorder = activityRecorder({ headerOf: () => ({}), ledger: { write: (_, row) => rows.push(row) }, modeOf: () => "marathon", env: {} })
  for (const i of [0,1]) {
    const options = { sessionId: "s", tools: [{}, { deferLoading: true }], messages: [{ source: { kind: "skill-catalog", entries: [{ name: "one" }] } }, ...(i ? [{ source: { kind: "compact-checkpoint" } }] : [])] }
    const stream = recorder.stream(options, async function* () {
      yield { type: "usage", usage: { inputTokens: 10, cacheReadTokens: i ? 2 : 9 } }
    })
    for await (const chunk of stream) assert.equal(chunk.type, "usage")
  }
  assert.equal(rows[1].catalog, "stable")
  assert.equal(rows[1].toolSchemaCount, 1)
  assert.equal(rows[1].prePlanSteps, 2)
  assert.deepEqual(rows[1].compaction, { promptSaved: 7, cacheReadDelta: -7 })
})
test("HXR-445 web_search configuration readiness", t => {
  const { home } = setup(t)
  assert.equal(web.searchReady(home), false)
  web.saveSearchKey("brave", "fake-test-only", home)
  assert.equal(web.searchReady(home), true)
})
test("HXR-446 all masked builtin families searchable with policy still applied", () => {
  const names = ["rea_unpack","workflow","schedule_create","kriya_bisect","session_search","provider","browser_click","kriya_milestones"]
  const belt = lean.leadBelt({ KRIYA_CONTEXT_ENGINE:"on", KRIYA_TOOL_SEARCH:"on" })
  const hidden = belt.deny(names, "")
  assert.deepEqual(lean.searchableBuiltins(names.map(name => ({name})), hidden, ["workflow"]).map(t => t.name), names.filter(n => n !== "workflow"))
})
for (const [runner, command, output, passed, skipped] of [
  ["vitest","vitest","Test Files 1 passed (1)\n Tests 12 passed | 3 skipped (15)",12,3],
  ["jest","jest","Tests: 2 skipped, 22 passed, 24 total",22,2],
  ["go","go test -v","--- PASS: TestA\n--- SKIP: TestB\nok pkg 1s",1,1],
  ["pytest","pytest","==== 9 passed, 3 skipped in 1.2s ====",9,3],
  ["unknown","make","private stdout",null,null],
  ["pytest","pytest","collected 0 items\nno tests ran in 0.01s",0,0],
]) test("HXR-447 exit zero " + command + " " + passed, async t => {
  const input = setup(t)
  confirmCheck(input.cwd, command)
  const value = await verifyStep({ ...input, run: async () => ({ ...pass, output }) })
  const summary = readProgress(input.cwd, input.sessionId).runs[0].tests
  assert.deepEqual(summary, value.tests)
  assert.deepEqual([summary.runner, summary.passed, summary.failed, summary.skipped], [runner, passed, passed === null ? null : 0, skipped])
  assert.ok(!JSON.stringify(summary).includes("private"))
  if (!passed && passed !== null) assert.match(verifyTool({}).output.render({}, value)[0].text, /zero tests/i)
})
test("HXR-448 final proof required and open tasks visible", async t => {
  const { cwd, sessionId } = setup(t)
  confirmCheck(cwd, "npm test")
  await saveMilestones(cwd, [{ title: "Payroll", done_when: "passes" }])
  savePlan(cwd, sessionId, { goal: "payroll", steps: [{ title: "pay", done_when: "passes", files: ["a.js"] }] })
  await bindPlan(cwd, sessionId)
  const p = readProgress(cwd, sessionId)
  const step = stepLabel(p.plan, 1)
  writeProgress(cwd, sessionId, { ...p, runs: [{ step, status: "pass" }] })
  const sync = async () => (await syncMilestones(cwd, sessionId)).milestones[0]
  assert.equal((await sync()).status, "active")
  assert.match(milestonesText(cwd), /unresolved.*Payroll/i)
  await verifyStep({ cwd, sessionId, step, run: async () => pass })
  const m = await sync()
  assert.equal(m.status, "done")
  assert.equal(m.proof.runId, readProgress(cwd, sessionId).runs.at(-1).runId)
  const { receiptFrom } = await import("../src/receipts.js")
  assert.equal(m.proof.chain, receiptFrom(readProgress(cwd,sessionId),{}).chain, "HXR-474: proof chain")
})
test("HXR-449 partial-only egress and damaged empty records stay visible", t => {
  const { home, cwd } = setup(t)
  fs.writeFileSync(join(cwd,"big"), "a".repeat(MAX_FILE_BYTES+1))
  createLedger({ home, headerOf: () => ({cwd}) }).request({ sessionId:"s", model:"balanced", messages:[{}] })
  assert.ok(readSent("s").partial)
  assert.match(progress.sentOf("s").sent.note, /size/i)
  fs.writeFileSync(join(home,"egress","s.json"), "{")
  assert.match(progress.sentOf("s").sent.note, /damaged/)
})
test("HXR-450 failed comparison retried even on same request", t => {
  const { home, cwd } = setup(t)
  const path = join(cwd,"pay.js"), text = "a unique line long enough for evidence"
  fs.writeFileSync(path, text)
  const ledger = createLedger({ home, headerOf: () => ({cwd}) })
  const options = { sessionId:"s", model:"balanced", messages:[{ content:text }] }
  const read = fs.readFileSync
  fs.readFileSync = (file,...args) => { if (file === path) throw Error(); return read(file,...args) }
  syncBuiltinESMExports()
  try { ledger.request(options) } finally { fs.readFileSync = read; syncBuiltinESMExports() }
  ledger.request(options)
  assert.equal(readSent("s").sent[0].path, "pay.js")
  assert.ok(readSent("s").coverage.includes("read"))
})
test("HXR-451 unmatched assertion lifecycle", () => {
  const row = { file:"a.js", parseState:"parsed", unmatched:[{}], count:1 }
  const state = (current, extra) => expectations.assertionDisposition([row], current, { changed:["a.js"], ...extra })[0].disposition
  assert.equal(state([row]), "pending")
  assert.equal(state([row], { accepted:[{path:"a.js"}] }), "approved")
  assert.equal(state([], { changed:[] }), "restored")
  assert.equal(state([], { verified:true }), "resolved")
  assert.equal(state([{ ...row, parseState:"unknown" }], { verified:true }), "pending")
})
test("HXR-452 damaged switches keep last good", t => {
  setup(t)
  fs.writeFileSync(switchesFile(), '{"everywhere":["alpha"],"projects":{}}')
  readSwitches()
  for (const bad of ["{","{}",'{"everywhere":[3]}']) {
    fs.writeFileSync(switchesFile(), bad)
    assert.deepEqual(readSwitches().everywhere, ["alpha"])
  }
})
for (const stage of ["create","write"]) test("HXR-453 durable trace health " + stage, t => {
  const { home, cwd } = setup(t)
  const dir = join(home,"decision-replay")
  if (stage === "create") fs.writeFileSync(dir, "blocked")
  const log = capture({ home, cwd, session:"private", env:{KRIYA_RUN_RECORD:"on"} })
  if (log) {
    fs.mkdirSync(join(dir,projectKey(cwd),log.id+".json"))
    log("open","secret")
  }
  const warning = fs.readFileSync(join(home,"trace-health.json"),"utf8")
  assert.match(warning, new RegExp(stage))
  assert.doesNotMatch(warning,/private|secret/)
})
test("HXR-454 API sample reports operations and negative cases", async t => {
  const { cwd } = setup(t)
  useStack(cwd, {app:"http://localhost:3100"})
  const dir = join(cwd,".kriya","contracts")
  fs.mkdirSync(dir,{recursive:true})
  const schema = { required:["a","b","c","d"] }
  const post = { "x-kriya-example":{ status:200, body:{a:1,b:1,c:1,d:1} }, requestBody:{ content:{ "application/json":{schema} } } }
  const paths = Object.fromEntries(Array.from({length:11}, (_,i)=>["/"+i,{post}]))
  fs.writeFileSync(join(dir,"api.openapi.json"),JSON.stringify({paths}))
  let n = 0
  const result = await apiGate({root:cwd,request:async()=>new Response("{}", {status:n++%5 ? 400 : 200})})
  assert.equal(result.status,"pass",result.excerpt)
  assert.match(result.note,/10 \/ 11 operations/)
  assert.match(result.note,/40 \/ 50/)
})

test("HXR-455 identical catalog after compaction never claims a change", async () => {
  const { catalogSnapshot } = await import("../src/local-skills.js")
  const message = (entries) => ({ source: { kind:"skill-catalog", entries }, content:[{ type:"text", text:"The available skill catalog changed.\n- a\n- b" }] })
  const a = { name:"a", description:"one" }, b = { name:"b", description:"two" }
  const session = {}
  const snapshot = catalogSnapshot()
  snapshot(session, [message([a,b])])
  const after = snapshot(session, [{source:{kind:"compact-checkpoint"}}, message([b,{description:"one",name:"a"}])])
  assert.doesNotMatch(after[1].content[0].text,/catalog changed/)
  assert.match(after[1].content[0].text,/- b/)
  assert.match(snapshot(session,[message([{...a,description:"new"},b])])[0].content[0].text,/catalog changed/)
})
test("HXR-456 requested task missing from a proved milestone stays unresolved", t => {
  const { cwd } = setup(t)
  assert.match(milestonesText(cwd,"Implement P2-T04, P2-T05 and P2-T06"), /Unresolved.*P2-T04.*P2-T05.*P2-T06/)
})
test("HXR-457 malformed milestone ledger cannot be silently replaced", async t => {
  const { cwd } = setup(t)
  const { milestonesFile } = await import("../src/milestones.js")
  await saveMilestones(cwd,[{title:"original", done_when:"ok"}])
  fs.writeFileSync(milestonesFile(cwd), "{")
  await assert.rejects(saveMilestones(cwd,[{title:"replace", done_when:"ok"}]),/milestones/i)
  assert.equal(fs.readFileSync(milestonesFile(cwd),"utf8"), "{")
})
test("HXR-458 summary counts ignore chatter and recognize empty runner reports", async () => {
  const { passingTests } = await import("../src/test-shape.js")
  assert.equal(passingTests("pytest","old 50 passed\n2 passed in 0.20s").passed, 2)
  assert.equal(passingTests("vitest"," Tests 0 passed (0)").warning,"Zero tests collected")
  assert.equal(passingTests("go test ./...","? example [no test files]").warning,"Zero tests collected")
  assert.equal(passingTests("go test ./...","ok example 0.3s").passed,null)
  assert.equal(passingTests("jest","Tests: 2 skipped, 1 failed, 4 passed, 7 total").failed,1)
})
test("HXR-459 provider names cannot inherit readiness from Object.prototype", t => {
  const {home} = setup(t)
  fs.writeFileSync(join(home,"web-search.json"), '{"provider":"constructor","key":"fake-test-only"}')
  assert.equal(web.searchReady(home), false)
})
test("HXR-460 unconfigured web search is hidden before the first prompt and restored after setup", async t => {
  const { home } = setup(t)
  const { apply } = await import("../plugins/web-search/index.js")
  const hooks = {}
  const old = process.env.KRIYA_CONTEXT_ENGINE
  process.env.KRIYA_CONTEXT_ENGINE = "on"
  try { apply({web:{registerSearchProvider(){}},on:(name,fn)=>{ hooks[name]=fn }}) }
  finally { if (old) process.env.KRIYA_CONTEXT_ENGINE=old; else delete process.env.KRIYA_CONTEXT_ENGINE }
  let deny
  const agent = {ctx:{tools:{restrict(mask) { deny = mask.deny; return () => { deny=[] } }}}}
  hooks["agent/created"]({agent})
  assert.deepEqual(deny,["web_search"])
  web.saveSearchKey("brave","fake-test-only",home)
  hooks["agent/inbox/inserted"]({agent})
  assert.deepEqual(deny,[])
})

test("HXR-461 Marathon capacity notice stays advisory and skips short tasks", async () => {
  const { planningCapacity } = await import("../src/work.js")
  const request = "Build P2-T04 and P2-T05"
  const input = { mode:"marathon", steps:6, maxSteps:24, request }
  assert.deepEqual(planningCapacity(input),{prePlanSteps:6,remaining:18,finalVerification:2})
  for (const delta of [{mode:"quick"},{steps:1},{planned:true},{request:"Fix spelling"},{maxSteps:5}])
    assert.equal(planningCapacity({...input,...delta}),undefined)
})
test("HXR-462 a new failure on the same plan invalidates its earlier milestone receipt", async t => {
  const { cwd, sessionId } = setup(t)
  confirmCheck(cwd,"npm test")
  await saveMilestones(cwd,[{title:"build",done_when:"ok"}])
  savePlan(cwd,sessionId,{goal:"finish",steps:[{title:"build",done_when:"ok"}]})
  await bindPlan(cwd,sessionId)
  const step = stepLabel(readProgress(cwd,sessionId).plan,1)
  const check = async exitCode => {
    await verifyStep({cwd,sessionId,step,run:async()=>({...pass,exitCode})})
    return (await syncMilestones(cwd,sessionId)).milestones[0]
  }
  assert.ok((await check(0)).proof)
  const failed = await check(1)
  assert.equal(failed.status,"active")
  assert.ok(!failed.proof && !failed.doneAt)
})
test("HXR-463 malformed retained entries render damage instead of throwing", t => {
  const { home } = setup(t)
  fs.mkdirSync(join(home,"egress"))
  fs.writeFileSync(join(home,"egress","s.json"),'{"sent":[null]}')
  assert.match(progress.sentOf("s").sent.note,/damaged/)
})
test("HXR-464 config-only damage preserves project-level disabled skills", t => {
  setup(t)
  fs.writeFileSync(switchesFile(), '{"everywhere":[],"projects":{"/p":["alpha"]}}')
  readSwitches()
  fs.writeFileSync(switchesFile(), '{"everywhere":[],"projects":null}')
  assert.deepEqual(readSwitches().projects,{"/p":["alpha"]})
})
test("HXR-465 historical assertion losses cannot be erased by an unknown parse", () => {
  const prior = {file:"a.test.js",unmatched:[{matcher:"equal"}],count:1,disposition:"pending"}
  const [row] = expectations.assertionDisposition([prior],[{file:prior.file,parseState:"unknown",unmatched:[]}],{verified:true})
  assert.equal(row.disposition,"pending")
  assert.deepEqual(row.unmatched,prior.unmatched)
})

test("HXR-466 a concurrent confirmation survives a stale automatic writer", async t => {
  const { cwd } = setup(t)
  const { adoptRules } = await import("../src/rules.js")
  noteFailure(cwd,fail.command,fail,()=>{
    adoptRules(cwd,["concurrent confirmation"])
    return new Date()
  })
  assert.deepEqual(listRules(cwd).confirmed, ["concurrent confirmation"])
})
test("HXR-467 a pass started before failure or under another check cannot prove a fix", t => {
  const { cwd } = setup(t)
  for (const delta of [{at:"2026-01-01"}, {receipt:"new"}]) {
    const runs = [{...fail,receipt:"old"}, {...ok,receipt:"old",...delta}]
    const notes = readNotes(join(cwd,"notes"))
    learnRuns(notes,runs)
    assert.ok(!notes.entries.some(e => e.fixed))
    assert.deepEqual(proposeFromProgress(cwd,{runs}),[])
  }
})
test("HXR-468 mid-assembly compaction cannot reuse a pointer from a previous snapshot", async () => {
  const {lateText} = await import("../src/late-text.js")
  const handlers = [], entries = [], session = {}, scope = {session}
  const ctx = {on:(_,fn)=>handlers.push(fn),systemPrompt:{context:entry=>entries.push(entry)}}
  let title = "one"
  const full = "long content ".repeat(50)
  for (const [name,text] of [["a",()=>title],["b",()=>full]]) lateText(ctx,{name,text},{KRIYA_CONTEXT_ENGINE:"on"})
  const sections = entries.map(e=>({name:e.name,text:e.text({scope})}))
  for (const fn of handlers) fn(session,{type:"user/message",seq:1,data:{source:{kind:"runtime-context",sections}}})
  title = "two"
  entries[0].text({scope})
  for (const fn of handlers) fn(session,{type:"compaction/end",data:{}})
  assert.equal(entries[1].text({scope}),full)
})
test("HXR-469 successful check cannot fabricate test counts for a non-test command", async () => {
  const {passingTests} = await import("../src/test-shape.js")
  const tests = passingTests("make","Tests are up to date: 5 skipped")
  assert.equal(tests.skipped,null)
  assert.equal(passingTests("go test ./...", "ok pkg 0.1s [no tests to run]").warning, "Zero tests collected")
})
test("HXR-470 historical done without a receipt remains explicitly unresolved", async t => {
  const {cwd} = setup(t)
  const {updateMilestones,readMilestones} = await import("../src/milestones.js")
  await updateMilestones(cwd,()=>({version:1,milestones:[{title:"Old task",status:"done",roles:[],doneWhen:"works"}]}))
  assert.notEqual(readMilestones(cwd).milestones[0].status,"done")
  assert.match(milestonesText(cwd),/Unresolved.*Old task/)
})
test("HXR-471 damaged rule history cannot be normalized away by a new failure", t => {
  const {home,cwd}=setup(t)
  fs.mkdirSync(join(home,"rules"))
  const file=join(home,"rules",projectKey(cwd)+".json")
  const original='{"confirmed":[{"text":"kept"}],"proposed":[],"seen":{"bad":null}}'
  fs.writeFileSync(file,original)
  noteFailure(cwd,fail.command,fail)
  assert.equal(fs.readFileSync(file,"utf8"),original)
})
test("HXR-472 flagged replay evidence is refused at the rule writer boundary", t => {
  const {cwd}=setup(t)
  for (const flags of [{onOriginals:true},{approved:[{}]},{kind:"environment"},{kind:"runtime"}]) {
    for (let i=0;i<2;i++) noteFailure(cwd,fail.command,{...fail,...flags})
    assert.deepEqual(listRules(cwd).proposed, [])
  }
})
test("HXR-475 bad-input sampling is bounded for large schemas and uses eligible fields", async () => {
  const {badBodies} = await import("../src/gates/api.js")
  const properties = {a:{},b:{},c:{},d:{type:"string",maxLength:2**32},e:{type:"string",maxLength:8}}
  const bad = badBodies({properties},{})
  assert.equal(bad.length,4)
  assert.ok(bad.some(([,body])=>body.e==="xxxxxxxxx"))
})
test("HXR-476 a check predating plan binding cannot complete a milestone", async t => {
  const {cwd,sessionId} = setup(t)
  confirmCheck(cwd,"npm test")
  await saveMilestones(cwd,[{title:"build",done_when:"ok"}])
  savePlan(cwd,sessionId,{goal:"finish",steps:[{title:"build",done_when:"ok"}]})
  const step = stepLabel(readProgress(cwd,sessionId).plan,1)
  await verifyStep({cwd,sessionId,step,run:async()=>pass})
  await bindPlan(cwd,sessionId)
  assert.equal((await syncMilestones(cwd,sessionId)).milestones[0].status,"active")
})
test("HXR-473 bare tools profile declares readiness without changing tool availability", async t => {
  const {home} = setup(t)
  const {apply} = await import("../plugins/web-search/index.js")
  const old = {...process.env}
  let section
  try {
    process.env.KRIYA_LOOP = "off"
    process.env.KRIYA_CONTEXT_ENGINE = "on"
    apply({web:{registerSearchProvider(){}}, systemPrompt:{context(entry){section=entry}}})
    assert.match(section.text(), /web_search is unconfigured/)
    web.saveSearchKey("brave","fake-test-only",home)
    assert.equal(section.text(),"")
  } finally {
    for (const key of ["KRIYA_LOOP","KRIYA_CONTEXT_ENGINE"]) {
      if (old[key] === undefined) delete process.env[key]
      else process.env[key] = old[key]
    }
  }
})
