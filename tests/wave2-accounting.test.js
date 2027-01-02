import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import * as budget from "../src/budget-settings.js"
import { apply } from "../plugins/budget/index.js"
import * as loop from "../plugins/loop/index.js"
import { runStep, savePlan } from "../src/loop.js"
import { settingsRoute } from "../plugins/settings-panel/index.js"
import { handler } from "../plugins/cockpit/index.js"
import { setDailyCap } from "../src/own-models.js"
import { spendGuard } from "../src/spend.js"
import { createActivityStore } from "../src/activity-ui.js"
import { joinRequests } from "../src/activity-stats.js"
import { readSession } from "../src/session-usage.js"
import { recordFile } from "../src/runrecord.js"
import { writeProgress } from "../src/verify.js"
import { projectRoot } from "../src/skill-switches.js"
import { activityRecorder, answerLedger } from "../src/activity-ledger.js"
import { startGatewayProxy } from "../src/gateway-proxy.js"

const { PRESETS:p, saveBudget, resolveBudget } = budget
const child = code => promisify(execFile)(process.execPath,["--input-type=module","-e",code])
const enter = async()=>({kind:"enter",messages:[]})
function send(home,body) {
  const origin="http://localhost:3000"
  return settingsRoute({home,env:{},session:()=>home})(new Request(origin+"/api/kriya.settings?budget=1&session=s",{
    headers:{origin,cookie:"dsh-auth-test=x","sec-fetch-site":"same-origin","x-kriya-budget":"1","content-type":"application/json"},
    method:body?"POST":"GET",body:JSON.stringify(body)
  }))
}
function setup(t) {
  const home=fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(),"wave2-")))
  const old=process.env.KRIYA_HOME
  process.env.KRIYA_HOME=home
  t.after(()=>{ if(old===undefined) delete process.env.KRIYA_HOME
    else process.env.KRIYA_HOME=old
    fs.rmSync(home,{recursive:true,force:true}) })
  return {home,file:join(home,"own-spend.json"),own:join(home,"own-models.json"),get:async()=> (await send(home)).json()}
}
function failRename(path) {
  const orig=fs.renameSync
  fs.renameSync=(a,b)=>{if(b===path) throw Error("simulated disk failure")
    return orig(a,b)}
  syncBuiltinESMExports()
  return ()=>{fs.renameSync=orig;syncBuiltinESMExports()}
}
test("HXR-410 active lead and builder stay tight through Standard → Continuous → Standard",async t=>{
  const {home,get}=setup(t), hooks={}
  apply({logger:()=>({}),on:(k,v)=>hooks[k]=v})
  const agent={id:"lead",session:{id:"s",header:{cwd:home}}}
  await hooks["agent/pre-step"]({agent,turn:1},enter)
  const b=loop.builderGuard()
  b.start("b",{}, {maxSteps:40,maxMinutes:15},home,"s")
  t.after(()=>b.end("b"))
  saveBudget(home,null,p.continuous)
  const v=await get()
  assert.equal(v.active.maxSteps,150)
  assert.equal(v.active.builders[0].maxMinutes,15)
  assert.equal(v.configured.mode,"continuous")
  assert.equal(v.nextTurn.maxSteps,null)
  saveBudget(home,null,p.standard)
  assert.equal((await get()).active.builders[0].maxSteps,40)
  b.end("b")
  hooks["agent/status"]({agent,status:"idle"})
  assert.equal((await get()).active,null)
})
test("HXR-411 damage preserves restrictive custom settings across processes",async t=>{
  const {home}=setup(t)
  saveBudget(home,null,{...p.standard,mode:"custom",maxSteps:2})
  fs.writeFileSync(join(home,"budgets.json"),"{")
  const result=await child('import {resolveBudget} from "./src/budget-settings.js";console.log(resolveBudget(null,{home:'+JSON.stringify(home)+'}).effective.maxSteps)')
  assert.equal(+result.stdout,2)
})
test("HXR-412 session cockpit resolves project while global editor stays global",async t=>{
  const {home,own,get}=setup(t)
  setDailyCap(500000,own)
  setDailyCap(123456,own,resolveBudget(home).key)
  const tab=handler({ownFile:own,ownOn:()=>true,folderOf:async()=>home,run:async()=>({code:1,stdout:""}),connections:async()=>[]})
  const v=await tab.read(new Request("http://localhost/?session=s"))
  assert.equal(v.own.cap.from,(await get()).spend.from)
  assert.equal(v.own.cap.limit,"$0.123456")
  assert.equal((await tab.models()).own.cap.limit,"$0.50")
})
test("HXR-413 tightened hard timeout subtracts elapsed without another pre-step",t=>{
  const {home}=setup(t)
  t.mock.timers.enable({apis:["setInterval","setTimeout","Date"],now:1000})
  let stops=0
  const g=loop.builderGuard(),live={}
  g.start("b",live,{maxMinutes:null,maxSteps:80},home,"s",()=>stops++)
  try {
    t.mock.timers.tick(90000)
    saveBudget(home,null,{...p.standard,mode:"custom",builderMinutes:1})
    t.mock.timers.tick(1000)
    t.mock.timers.tick(28999)
    assert.equal(stops,0)
    t.mock.timers.tick(1)
    assert.equal(stops,1)
    assert.equal(live.stopped,"1 minutes")
  } finally {g.end("b")}
})
test("HXR-414 two independent writers preserve every charge and unpriced answer",async t=>{
  const {file}=setup(t)
  const code='import {spendGuard} from "./src/spend.js";const g=spendGuard({file:'+JSON.stringify(file)+'});for(let i=0;i<150;i++){g.add({reportedCostMicroUsd:3});g.add({})}'
  await Promise.all([child(code),child(code)])
  const v=spendGuard({file}).today()
  assert.deepEqual([v.microUsd,v.unpriced],[900,300])
})
test("HXR-415 failed counter writes are durable and directory substitution blocks",async t=>{
  const {file}=setup(t)
  const restore=failRename(file)
  try {spendGuard({file}).add({reportedCostMicroUsd:5})} finally {restore()}
  const code='import {spendGuard} from "./src/spend.js";console.log(spendGuard({file:'+JSON.stringify(file)+',capMicroUsd:5}).refusal())'
  assert.match((await child(code)).stdout,/used up|can't read/)
  fs.mkdirSync(file)
  assert.equal(spendGuard({file}).today().damaged,true)
  assert.match((await child(code)).stdout,/can't read/)
})
test("HXR-416 second write failure rolls back both limits",async t=>{
  const {home,own,get}=setup(t)
  saveBudget(home,null,p.standard)
  const v=await get(),restore=failRename(own)
  try {assert.equal((await send(home,{revision:v.revision,action:"save",scope:"global",settings:p.continuous,cap:null})).status,409)} finally {restore()}
  assert.equal((await get()).effective.maxSteps,150)
  assert.equal((await get()).spend.microUsd,null)
})
test("HXR-417 persisted revision rejects stale saves including ABA and simultaneous writers",async t=>{
  const {home,get}=setup(t)
  saveBudget(home,null,p.standard)
  const body={revision:(await get()).revision,action:"save",scope:"global",settings:p.long,cap:"1"}
  saveBudget(home,null,p.continuous)
  saveBudget(home,null,p.standard)
  assert.equal((await send(home,body)).status,409)
  body.revision=(await get()).revision
  const code='import {settingsRoute} from "./plugins/settings-panel/index.js";'+send.toString()+';console.log((await send('+JSON.stringify(home)+','+JSON.stringify(body)+')).status)'
  assert.deepEqual((await Promise.all([child(code),child(code)])).map(r=>Number(r.stdout)).sort(),[200,409])
})
test("HXR-418 prune replay counts 180 unique results and resets with turn",async()=>{
  const s=createActivityStore(),session={id:"s"}
  const result=i=>s.sessionEvent(session,{type:"tool/result",data:{message:{toolCallId:i,toolName:"compaction/prune"}}})
  for(let i=0;i<196;i++) result(i%180)
  assert.equal((await s.snapshot("s")).telemetry.tools,180)
  s.sessionEvent(session,{type:"turn/start"})
  result(0)
  assert.equal((await s.snapshot("s")).telemetry.tools,1)
})
test("HXR-419 lead and total token scopes",async t=>{
  const {home}=setup(t),s=createActivityStore({ownerOf:()=>true})
  s.created({agent:{id:"a",session:{id:"s",header:{cwd:home}}}})
  s.created({agent:{id:"b",session:{id:"h",header:{cwd:home,parentSession:"s",delegationDepth:1}}}})
  s.usage("s",{inputTokens:3})
  s.usage("h",{outputTokens:5})
  const v=(await s.snapshot("s")).telemetry
  assert.deepEqual([v.leadTokens,v.totalTokens],[3,8])
})
test("HXR-420 ID-less concurrent requests carry distinct local identities over HTTP despite 2ms skew",async t=>{
  setup(t)
  const rows=[],ledger={write:(kind,data)=>rows.push({kind,...data,t:kind==="request"?12:10,z:0})}
  const relay=await startGatewayProxy({encode:false,offline:"off",routes:{"own-1":{provider:"openrouter",model:"m",url:"https://example.invalid/v1"}},onAnswer:answerLedger(()=>{},ledger),
    fetchImpl:async(url,opts)=>{assert.ok(!new Headers(opts.headers).has("x-kriya-request-id"));return new Response('{"choices":[]}',{headers:{"content-type":"application/json"}})}})
  t.after(()=>relay.close())
  const recorder=activityRecorder({ledger,headerOf:()=>({})})
  await Promise.all(["s","other"].map(async sessionId=>{
    for await(const chunk of recorder.stream({sessionId,model:"own-1"},async function*(){
      await (await fetch(relay.url+"/api/harness/v1/chat/completions",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({model:"own-1",messages:[]})})).text()
      yield {type:"text"}
    })) assert.equal(chunk.type,"text")
  }))
  assert.equal(rows.length,4)
  assert.ok(rows.every(r=>r.requestId))
  assert.equal(new Set(rows.map(r=>r.requestId)).size,2)
  const joined=joinRequests(rows)
  assert.equal(joined.length,2)
  assert.ok(joined.every(r=>r.kind==="uncounted" && r.session))
})
test("HXR-421 progress changes invalidate usage with untouched records",t=>{
  const {home}=setup(t),file=recordFile(home,"s",home)
  fs.mkdirSync(dirname(file),{recursive:true})
  fs.writeFileSync(file,'{"kind":"session"}\n')
  const get=()=>readSession(home,"s",{home})
  const before=get()
  assert.ok(before)
  writeProgress(projectRoot(home),"s",{runs:[{at:new Date().toISOString(),step:"x",status:"fail"}]})
  assert.notEqual(get(),before)
})
for(const changed of [false,true]) test("HXR-422 truncated builder "+(changed?"partial":"zero")+" writes",async t=>{
  const {home}=setup(t)
  savePlan(home,"s",{goal:"test",steps:[{title:"make",done_when:"green"}]})
  let count=0,checks=0
  const result=await runStep({cwd:home,sessionId:"s",n:1,guard:{snapshot:async()=>changed?String(count):"same"},
    spawn:async()=>{count++;return {stopReason:"max-tokens",output:[]}},verify:async()=>{checks++;return {status:"pass"}}})
  assert.equal(result.status,"truncated")
  assert.equal(count,1)
  assert.equal(checks,changed?1:0)
  assert.match(result.note,changed?/partial/i:/no file/i)
})
test("HXR-423 truncated polish restores and rechecks passing tree",async t=>{
  const {home}=setup(t)
  savePlan(home,"s",{goal:"test",steps:[{title:"make",done_when:"green"}]})
  let restored,checks=0
  const result=await runStep({cwd:home,sessionId:"s",n:1,polish:{snapshot:async()=> "pass",restore:async x=>restored=x,critique:async()=>[{severity:"major",issue:"x"}]},
    spawn:async(a,b,live)=>({stopReason:live.polish?"max-tokens":"completed",output:[]}),verify:async()=>{checks++;return {status:"pass"}}})
  assert.equal(restored,"pass")
  assert.equal(checks,2)
  assert.equal(result.polishReverted,true)
  assert.match(result.note,/max-tokens/)
})
test("HXR-424 lead gets one recovery per independent user turn including interactive",()=>{
  const events=[],agent={session:{get seq(){return events.length},eventAt:i=>events[i]}}
  for(let turn=0;turn<2;turn++){
    events.push({type:"user/message",data:{source:{kind:"user"}}})
    for(let i=0;i<2;i++){
      events.push({type:"turn/end",data:{reason:{kind:"max-tokens"}}})
      assert.equal(loop.cutRecovery(agent).again,i===0)
    }
  }
})
test("HXR-425 legacy 2ms stop coalesces only without competing evidence",()=>{
  const a={kind:"answer",provider:"openrouter",model:"m",outcome:"aborted",t:10,z:0}
  const r={kind:"request",where:"own",model:"OpenRouter · m",ended:"stopped",session:"s",t:12,z:0}
  assert.equal(joinRequests([a,r]).length,1)
  assert.equal(joinRequests([a,r,{...r,t:13}]).length,3)
  assert.equal(joinRequests([{...a,requestId:"a"},{...r,requestId:"b"}]).length,2)
  const counted={...r,input:1,output:2}
  const price={...a,input:1,output:2,cost:7}
  assert.equal(joinRequests([price,counted,{...counted,session:"other"}]).length,3)
  assert.equal(joinRequests([price,{...counted,model:"OpenRouter · unrelated"}]).length,2)
})
test("HXR-426 interactive truncation never displays Done",async()=>{
  const store=createActivityStore(),session={id:"s"}
  store.sessionEvent(session,{type:"turn/end",data:{reason:{kind:"max-tokens"}}})
  const v=await store.snapshot("s")
  assert.match(v.label,/cut off|truncated/i)
  assert.match(v.stopNotice,/max-tokens/)
})
test("HXR-427 truncated explore take cannot win on unchanged files",async t=>{
  const {home}=setup(t)
  savePlan(home,"s",{goal:"test",steps:[{title:"design",role:"graphics",files:["a.js"],explore:2,done_when:"green"}]},undefined,{v2:true,roles:["graphics"],explore:true})
  let runs=0
  const result=await runStep({cwd:home,sessionId:"s",n:1,explore:{snapshot:async()=>"base",restore:async()=>{}},
    spawn:async()=>({stopReason:"max-tokens",output:[]}),verify:async()=>{runs++;return {status:"pass"}}})
  assert.equal(result.status,"truncated")
  assert.equal(runs,0)
})
test("HXR-428 invalid unpriced counts are damaged",t=>{
  const {file}=setup(t),guard=spendGuard({file,capMicroUsd:10})
  fs.writeFileSync(file,JSON.stringify({...guard.today(),unpriced:-2}))
  assert.ok(guard.refusal())
})
test("HXR-429 interrupted paired save reconciles before a fresh guard reads limits",async t=>{
  const {home,get,own}=setup(t)
  saveBudget(home,null,{...p.standard,mode:"custom",maxSteps:2})
  const body={action:"save",scope:"global",settings:p.continuous,cap:"1",revision:(await get()).revision}
  const code='import fs from "node:fs";import {syncBuiltinESMExports} from "node:module";import {settingsRoute} from "./plugins/settings-panel/index.js";'+send.toString()+
    ';const orig=fs.renameSync;fs.renameSync=(a,b)=>{if(b==='+JSON.stringify(own)+')process.exit(17);orig(a,b)};syncBuiltinESMExports();await send('+JSON.stringify(home)+','+JSON.stringify(body)+')'
  await assert.rejects(child(code),{code:17})
  assert.equal(resolveBudget(home).effective.maxSteps,2)
  assert.equal((await get()).spend.microUsd,null)
  assert.equal((await send(home,{...body,revision:(await get()).revision})).status,200)
})
test("HXR-430 cap-only ABA invalidates stale budget revision",async t=>{
  const {get,own,home}=setup(t)
  setDailyCap(500000,own)
  const {revision}=await get()
  setDailyCap(100000,own)
  setDailyCap(500000,own)
  assert.equal((await send(home,{revision,action:"save",scope:"global",settings:p.long})).status,409)
})
test("HXR-431 later builder in same lead turn cannot inherit a pending increase",async t=>{
  const {home,get}=setup(t),hooks={}
  apply({logger:()=>({}),on:(k,v)=>hooks[k]=v})
  const agent={id:"lead",session:{id:"s",header:{cwd:home}}}
  await hooks["agent/pre-step"]({agent,turn:1},enter)
  saveBudget(home,null,p.continuous)
  const g=loop.builderGuard()
  g.start("late",{}, {maxSteps:80,maxMinutes:null},home,"s")
  t.after(()=>{g.end("late");hooks["agent/status"]({agent,status:"idle"})})
  const b=(await get()).active.builders[0]
  assert.deepEqual([b.maxSteps,b.maxMinutes],[40,15])
})
test("HXR-432 empty usage is not a measured zero-token answer",async()=>{
  const {answerOf,usageOf}=await import("../src/gateway-proxy.js")
  assert.equal(answerOf('{"usage":{}}'),null)
  assert.equal(usageOf('{"usage":{}}'),null)
})
test("HXR-433 accounting failure marker survives a new process even without a pending receipt",async t=>{
  const {file}=setup(t)
  const restore=failRename(file+".pending")
  try {spendGuard({file}).add({reportedCostMicroUsd:10})} finally {restore()}
  const code='import {spendGuard} from "./src/spend.js";console.log(spendGuard({file:'+JSON.stringify(file)+',capMicroUsd:100}).refusal())'
  const result=(await child(code)).stdout
  assert.match(result,/accounting interrupted/i)
  assert.doesNotMatch(result,/mv '/)
})
test("HXR-434 explicit identity disambiguates repeated provider IDs in builder lineage",async()=>{
  const {builderLineage}=await import("../src/activity-stats.js")
  const a={kind:"answer",id:"repeated",provider:"openrouter",model:"m",t:10,z:0,input:3,output:1}
  const r={kind:"request",id:"repeated",session:"s",where:"own",model:"OpenRouter · m",t:12,z:0,role:"builder"}
  const asks=joinRequests([{...a,cost:8,requestId:"b"},{...a,cost:2,requestId:"a"},{...r,requestId:"a"},{...r,requestId:"b"}])
  assert.deepEqual(asks.map(row=>row.money),[2,8])
  const lines=builderLineage(asks,{session:"s",from:0,to:20},{})
  assert.deepEqual(lines.map(row=>[row.request,row.micros]),[["a","2"],["b","8"]])
})
test("HXR-435 legacy last-good limits survive damage after a successful read",t=>{
  const {home}=setup(t),file=join(home,"budgets.json")
  fs.writeFileSync(file,JSON.stringify({v:1,global:{...p.standard,mode:"custom",maxSteps:4},projects:{}}))
  assert.equal(resolveBudget(home).effective.maxSteps,4)
  fs.writeFileSync(file,"{")
  const v=resolveBudget(home)
  assert.ok(v.damaged)
  assert.equal(v.effective.maxSteps,4)
})
test("HXR-436 v2 snapshot alone distinguishes zero writes on truncation",async t=>{
  const {home}=setup(t)
  savePlan(home,"s",{goal:"test",steps:[{title:"make",done_when:"green"}]})
  const result=await runStep({cwd:home,sessionId:"s",n:1,v2:{snapshot:async()=>"unchanged"},
    spawn:async()=>({stopReason:"max-tokens",output:[]}),verify:async()=>assert.fail("checked unchanged files")})
  assert.equal(result.writes,"none")
})
