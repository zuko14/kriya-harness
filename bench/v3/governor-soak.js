// Harness 3.0 HX9 exit check: the governor soak on a fake gateway (no model, nothing leaves this
// machine). Real time: the fake gateway allows 60 chat requests in any 60 s (harness.rpm's
// default) and answers 429 past it; the real relay with the default governor (54 a minute, 4
// remote slots) sits in front. Three sessions (main), a 4-part Swarm (sub) and a side thread send
// requests with short think times for SOAK_MINUTES (default 30). Prints one line a minute and a
// final JSON line: requests served, 429s from the gateway, the governor's counts, heap use.
import { startGatewayProxy } from "../../src/gateway-proxy.js"
import { createGovernor } from "../../src/governor.js"
import { chat, startFakeGateway } from "../../tests/fixtures/hx/fake-gateway.js"

const minutes = Number(process.env.SOAK_MINUTES ?? 30)
const fake = await startFakeGateway({ limit: 60, windowMs: 60_000, delayMs: 200 })
const governor = createGovernor()
const relay = await startGatewayProxy({ target: fake.url, encode: false, governor })
const roles = ["main", "main", "main", "sub", "sub", "sub", "sub", "side"]
const end = Date.now() + minutes * 60_000
const statuses = {}
const heap0 = process.memoryUsage().heapUsed
const think = () => new Promise((r) => setTimeout(r, 500 + Math.random() * 2500))
const lanes = roles.map(async (role) => {
  while (Date.now() < end) {
    const s = await chat(relay.url, role).catch(() => 0)
    statuses[s] = (statuses[s] ?? 0) + 1
    await think()
  }
})
const started = Date.now()
const tick = setInterval(() => {
  const st = governor.state()
  console.log(JSON.stringify({ minute: Math.round((Date.now() - started) / 60_000), served: fake.state.ok, gateway429: fake.state.limited, statuses, rpm: st.rpm, queued: st.queued, maxInFlight: fake.state.maxInFlight, heapMB: Math.round(process.memoryUsage().heapUsed / 1e6) }))
}, 60_000)
await Promise.all(lanes)
clearInterval(tick)
await relay.close()
await fake.close()
const st = governor.state()
console.log(JSON.stringify({ final: true, minutes, served: fake.state.ok, gateway429: fake.state.limited, statuses, governor: { rpm: st.rpm, served: st.served, limited: st.limited, refused: st.refused, bypassed: st.bypassed, avgWaitMs: Math.round(st.waitedMs / Math.max(1, st.served)) }, maxInFlight: fake.state.maxInFlight, heapStartMB: Math.round(heap0 / 1e6), heapEndMB: Math.round(process.memoryUsage().heapUsed / 1e6) }))
